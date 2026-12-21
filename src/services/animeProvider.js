import { getCustomAnimes } from '../lib/firebaseSync';
import { sanitizePosterUrl, sanitizeBannerUrl } from '../lib/api';
import { titlesMatchStrictly as strictTitleMatch, isPlaceholderTitle } from '../lib/animeMatch';
import { buildAnimeIdentityQueryParams } from '../lib/animeNavigation';

/**
 * Unified API Adapter Layer (`services/animeProvider.js`)
 *
 * Standardized Internal Schema:
 * {
 *   id: string,
 *   title: string,
 *   poster: string,
 *   banner?: string,
 *   type: 'movie' | 'series',
 *   network: 'disney-hotstar' | 'crunchyroll' | 'disney-channel' | 'hungama',
 *   language: string,
 *   episodes: [{ number: number, title: string, streamUrl: string, server: string, playbackType?: 'hls' | 'mp4' | 'iframe', language?: string }]
 * }
 */

export const NETWORKS = [
  {
    id: 'disney-hotstar',
    slug: 'disney-hotstar',
    name: 'Disney+ Hotstar',
    shortName: 'Disney+ hotstar',
    tagline: 'Exclusive anime streams, dark thrillers, and blockbuster theatrical films',
    accentColor: '#1f80e0',
    gradientFrom: '#04123b',
    gradientTo: '#09246b',
  },
  {
    id: 'crunchyroll',
    slug: 'crunchyroll',
    name: 'Crunchyroll',
    shortName: 'crunchyroll',
    tagline: 'Simulcasts, shounen hits, seasonal drops, and fan favorites',
    accentColor: '#F47521',
    gradientFrom: '#3d1904',
    gradientTo: '#1c0c04',
  },
  {
    id: 'disney-channel',
    slug: 'disney-channel',
    name: 'Disney Channel',
    shortName: 'Disney CHANNEL',
    tagline: 'Animated classics, family adventures, and Studio Ghibli wonders',
    accentColor: '#00A8E8',
    gradientFrom: '#03324d',
    gradientTo: '#051e30',
  },
  {
    id: 'hungama',
    slug: 'hungama',
    name: 'Hungama',
    shortName: 'hungama',
    tagline: 'Hindi dubbed legends, nostalgic action series, and all-time favorites',
    accentColor: '#FFB800',
    gradientFrom: '#3b2402',
    gradientTo: '#1e1202',
  },
  {
    id: 'netflix',
    slug: 'netflix',
    name: 'Netflix',
    shortName: 'NETFLIX',
    tagline: 'Original anime series, cyberpunk thrillers, and exclusive global premieres',
    accentColor: '#E50914',
    gradientFrom: '#3b0408',
    gradientTo: '#140204',
  },
  {
    id: 'prime-video',
    slug: 'prime-video',
    name: 'Prime Video',
    shortName: 'prime video',
    tagline: 'Acclaimed anime films, action sagas, and cult theatrical gems',
    accentColor: '#00A8E1',
    gradientFrom: '#04273b',
    gradientTo: '#071426',
  },
  {
    id: 'cartoon-network',
    slug: 'cartoon-network',
    name: 'Cartoon Network',
    shortName: 'CN',
    tagline: 'Iconic action cartoons, Dragon Ball battles, and classic TV favorites',
    accentColor: '#ffffff',
    gradientFrom: '#1f1f24',
    gradientTo: '#09090d',
  },
  {
    id: 'sony-yay',
    slug: 'sony-yay',
    name: 'Sony YAY!',
    shortName: 'Sony YAY!',
    tagline: 'Hindi & regional anime hits, Ninja adventures, and weekend marathons',
    accentColor: '#A855F7',
    gradientFrom: '#2d0b4f',
    gradientTo: '#130524',
  },
];

const NETWORK_ALIAS_MAP = {
  'disney-hotstar': 'disney-hotstar',
  'disney+ hotstar': 'disney-hotstar',
  'disney plus hotstar': 'disney-hotstar',
  hotstar: 'disney-hotstar',
  disneyplus: 'disney-hotstar',
  'disney+': 'disney-hotstar',
  crunchyroll: 'crunchyroll',
  cr: 'crunchyroll',
  funimation: 'crunchyroll',
  'disney-channel': 'disney-channel',
  'disney channel': 'disney-channel',
  disneychannel: 'disney-channel',
  'disney xd': 'disney-channel',
  disneyxd: 'disney-channel',
  cartoon: 'cartoon-network',
  cartoons: 'cartoon-network',
  'cartoon-network': 'cartoon-network',
  'cartoon network': 'cartoon-network',
  cartoonnetwork: 'cartoon-network',
  cn: 'cartoon-network',
  toonami: 'cartoon-network',
  hungama: 'hungama',
  'hungama tv': 'hungama',
  hungamatv: 'hungama',
  netflix: 'netflix',
  nf: 'netflix',
  'prime-video': 'prime-video',
  'prime video': 'prime-video',
  primevideo: 'prime-video',
  amazon: 'prime-video',
  'amazon prime': 'prime-video',
  'amazon prime video': 'prime-video',
  'sony-yay': 'sony-yay',
  'sony yay': 'sony-yay',
  'sony yay!': 'sony-yay',
  sonyyay: 'sony-yay',
  animax: 'sony-yay',
};

const NETWORK_KEYWORDS = {
  netflix: [
    'cyberpunk', 'edgerunners', 'castlevania', 'devilman', 'baki', 'kengan ashura',
    'seven deadly sins', 'nanatsu no taizai', 'beastars', 'pluto', 'delicious in dungeon',
    'dungeon meshi', 'sakamoto days', 'ranma', 'violet evergarden', 'great pretender',
    'komi can\'t communicate', 'blue box', 'dorohedoro', 'blue period', 'carole & tuesday',
    'aggregator', 'aggretsuko', 'neon genesis evangelion', 'a silent voice', 'bubble',
    'scott pilgrim', 'arcane', 'record of ragnarok', 'kakegurui', 'spriggan',
  ],
  'prime-video': [
    'chainsaw man', 'vinland saga', 'dororo', 'made in abyss', 'banana fish', 'look back',
    'wotakoi', 'kabaneri', 're:creators', 'psycho-pass', 'ghost in the shell', 'akira',
    'rebuild of evangelion', 'evangelion', 'blade of the immortal', 'inuyashiki',
    'grand blue', 'hello world', 'weathering with you', 'your name', 'suzume',
    'i want to eat your pancreas', 'jujutsu kaisen 0', 'the boy and the heron',
  ],
  'cartoon-network': [
    'dragon ball', 'dragon ball z', 'dragon ball super', 'broly', 'ben 10', 'teen titans',
    'adventure time', 'regular show', 'gumball', 'samurai jack', 'powerpuff girls', 'dexter',
    'johnny bravo', 'courage', 'scooby-doo', 'generator rex', 'transformers',
    'pokemon', 'pokémon', 'beyblade', 'bakugan', 'inazuma eleven', 'yu-gi-oh',
    'naruto', 'one piece', 'we bare bears', 'the loud house',
  ],
  'sony-yay': [
    'naruto', 'shippuden', 'boruto', 'shin-chan', 'shinchan', 'crayon shin', 'ninja hattori', 'kochikame',
    'perman', 'kiteretsu', 'jujutsu kaisen 0', 'paap-o-meter', 'obocchama', 'kicko',
    'honey bunny', 'taarak mehta', 'harry & bunnie', 'prince jai',
  ],
  hungama: [
    'shin-chan', 'shinchan', 'crayon shin', 'doraemon', 'stand by me',
    'ninja hattori', 'perman', 'kiteretsu', 'kochikame', 'lucky man', 'ultra b',
    'beyblade', 'pokemon', 'pokémon', 'digimon', 'inazuma eleven', 'chhota bheem',
    'motu patlu', 'roll no 21', 'oggy', 'bakugan', 'hantaro', 'kiteretsu daihyakka',
  ],
  'disney-channel': [
    'phineas and ferb', 'gravity falls', 'kim possible', 'ducktales', 'owl house',
    'amphibia', 'star vs', 'randy cunningham', 'kick buttowski', 'kid vs kat',
    'avatar: the last airbender', 'avatar the last airbender',
    'legend of korra', 'big hero 6', 'spirited away', 'howl\'s moving castle',
    'howls moving castle', 'princess mononoke', 'my neighbor totoro', 'ponyo',
    'kiki\'s delivery service', 'castle in the sky', 'nausicaa', 'milo murphy',
    'mickey mouse', 'jake and the never land pirates', 'soFIA the first',
  ],
  'disney-hotstar': [
    'bleach', 'thousand-year blood war', 'tokyo revengers', 'summer time rendering',
    'heavenly delusion', 'undead unluck', 'sand land', 'go! go! loser ranger',
    'code geass', 'mission: yozakura', 'ishura', 'black rock shooter',
    'star wars visions', 'marvel', 'parasyte', 'erased', 'monster', 'another',
    'overlord', 'your name', 'suzume', 'weathering with you', 'a silent voice',
    'i want to eat your pancreas', '5 centimeters per second', 'the garden of words',
    'the boy and the heron',
  ],
  crunchyroll: [
    'solo leveling', 'jujutsu kaisen', 'demon slayer', 'kimetsu no yaiba',
    'mugen train', 'attack on titan', 'frieren', 'kaiju no. 8', 'kaiju no 8',
    'dandadan', 'dan da dan', 'blue lock', 'bluelock', 'chainsaw man',
    'reze arc', 'one piece', 'spy x family', 'wind breaker', 'black clover',
    'vinland saga', 'hunter x hunter', 'fullmetal alchemist', 'haikyu',
    'my hero academia', 'mob psycho', 'hell\'s paradise', 'hells paradise',
    'oshi no ko', 'apothecary diaries', 'shangri-la frontier', 're:zero',
    'sword art online', 'that time i got reincarnated as a slime', 'mashle',
    'mushoku tensei', 'black torch', 'heaven official', 'kuroko',
    'gantz', 'arifureta', 'thunder 3',
  ],
};

const RENIME_NETWORK_SLUG_MAP = {
  hungama: 'hungama-tv',
  'sony-yay': 'sony-yay',
  'disney-hotstar': 'disney',
  'disney-channel': 'disney-channel',
  'cartoon-network': 'cartoon-network',
  crunchyroll: 'crunchyroll',
  netflix: 'netflix',
  'prime-video': 'prime-video',
};

function normalizeLangMatchKey(raw) {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\[.*?\]|\(.*?\)/g, ' ')
    .replace(/\b(hindi|english|sub|dub|dual|multi[\s-]*audio|season\s*\d+|part\s*\d+|hd|4k)\b/g, ' ')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

let cachedRenimeLangIndex = null;
let cachedRenimeLangPromise = null;
const RENIME_LANG_INDEX_TTL_MS = 10 * 60 * 1000;

export async function getVerifiedRenimeLanguageIndex() {
  if (
    cachedRenimeLangIndex &&
    Date.now() - cachedRenimeLangIndex.fetchedAt < RENIME_LANG_INDEX_TTL_MS
  ) {
    return cachedRenimeLangIndex;
  }
  if (cachedRenimeLangPromise) return cachedRenimeLangPromise;

  cachedRenimeLangPromise = (async () => {
    try {
      const json = await fetchJsonWithTimeout('/api/renime/language-index', {}, 8500);
      const data = json?.data;
      if (data && typeof data === 'object') {
        const toSet = (arr) =>
          new Set((Array.isArray(arr) ? arr : []).map(normalizeLangMatchKey).filter((k) => k.length >= 2));
        cachedRenimeLangIndex = {
          hindiSet: toSet(data.hindiTitles),
          englishSet: toSet(data.englishTitles),
          hungamaSet: toSet(data.hungamaTitles),
          sonyYaySet: toSet(data.sonyYayTitles),
          fetchedAt: Date.now(),
        };
        return cachedRenimeLangIndex;
      }
    } catch {}
    return {
      hindiSet: new Set(),
      englishSet: new Set(),
      hungamaSet: new Set(),
      sonyYaySet: new Set(),
      fetchedAt: Date.now(),
    };
  })().finally(() => {
    cachedRenimeLangPromise = null;
  });

  return cachedRenimeLangPromise;
}

/**
 * Resolve any network slug/alias into a canonical network ID.
 */
export function resolveNetworkId(rawNetwork) {
  if (!rawNetwork) return null;
  const key = String(rawNetwork).trim().toLowerCase();
  if (NETWORK_ALIAS_MAP[key]) return NETWORK_ALIAS_MAP[key];
  const slug = key.replace(/[^a-z0-9+]+/g, '-').replace(/^-+|-+$/g, '');
  if (NETWORK_ALIAS_MAP[slug]) return NETWORK_ALIAS_MAP[slug];
  if (slug.includes('hotstar')) return 'disney-hotstar';
  if (slug.includes('crunchy')) return 'crunchyroll';
  if (slug.includes('disney') && slug.includes('channel')) return 'disney-channel';
  if (slug.includes('hungama')) return 'hungama';
  if (slug.includes('netflix')) return 'netflix';
  if (slug.includes('prime') || slug.includes('amazon')) return 'prime-video';
  if (slug.includes('cartoon-network') || slug === 'cn') return 'cartoon-network';
  if (slug.includes('sony') || slug.includes('yay')) return 'sony-yay';
  return null;
}

export function getNetworks() {
  return NETWORKS;
}

export function getNetworkById(networkId) {
  const resolved = resolveNetworkId(networkId) || 'crunchyroll';
  return NETWORKS.find((n) => n.id === resolved) || NETWORKS[1];
}

/**
 * Infer normalized media type ('movie' | 'series') from any API response.
 */
export function normalizeMediaType(raw) {
  if (!raw) return 'series';
  const rawType = String(raw.type || raw.format || raw.mediaType || '').trim().toLowerCase();
  if (rawType === 'movie' || rawType === 'film' || rawType === 'theatrical') {
    return 'movie';
  }
  if (raw.categories && (raw.categories.movies === true || raw.categories.movie === true)) {
    return 'movie';
  }
  const genres = Array.isArray(raw.genres)
    ? raw.genres.map((g) => String(g).toLowerCase())
    : typeof raw.genres === 'string'
    ? raw.genres.toLowerCase().split(/[,/|;]+/).map((s) => s.trim())
    : [];
  if (genres.some((g) => g === 'movie' || g === 'film')) {
    return 'movie';
  }
  return 'series';
}

/**
 * Automatic Network-Detection Helper
 * Maps shows to Disney+ Hotstar, Crunchyroll, Disney Channel, or Hungama using
 * explicit metadata, tags, studio/franchise keywords, and graceful deterministic fallback.
 */
export function detectNetwork(rawShow) {
  if (!rawShow || typeof rawShow !== 'object') return 'crunchyroll';

  // 1. Check explicit network / platform / streaming tags
  const explicitCandidates = [
    rawShow.network,
    rawShow.platform,
    rawShow.channel,
    rawShow.streamingOn,
    ...(Array.isArray(rawShow.networks) ? rawShow.networks : []),
    ...(Array.isArray(rawShow.tags) ? rawShow.tags : []),
  ];
  for (const cand of explicitCandidates) {
    const resolved = resolveNetworkId(cand);
    if (resolved) return resolved;
  }

  // 2. Check categories object
  if (rawShow.categories && typeof rawShow.categories === 'object') {
    for (const [k, v] of Object.entries(rawShow.categories)) {
      if (v === true) {
        const resolved = resolveNetworkId(k);
        if (resolved) return resolved;
      }
    }
    if (rawShow.categories.cartoon || rawShow.categories.cartoons || rawShow.categories['just-in-cartoons']) {
      return 'disney-channel';
    }
  }

  // 3. Keyword matching across title, alt titles, studio, genres, description
  const haystack = [
    rawShow.title,
    rawShow.titleEnglish,
    rawShow.titles?.english,
    rawShow.titles?.romaji,
    rawShow.name,
    rawShow.studio,
    Array.isArray(rawShow.studios) ? rawShow.studios.map((s) => s?.name || s).join(' ') : '',
    Array.isArray(rawShow.genres) ? rawShow.genres.join(' ') : rawShow.genres,
    rawShow.isCartoon ? 'cartoon' : '',
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  for (const netId of [
    'netflix',
    'prime-video',
    'cartoon-network',
    'sony-yay',
    'hungama',
    'disney-channel',
    'disney-hotstar',
    'crunchyroll',
  ]) {
    const kws = NETWORK_KEYWORDS[netId] || [];
    if (kws.some((kw) => haystack.includes(kw))) {
      return netId;
    }
  }

  // 4. Studio & Genre deterministic rules (zero random hash bucketing)
  const mediaType = normalizeMediaType(rawShow);
  const studioStr = String(rawShow.studio || rawShow.studios?.[0]?.name || '').toLowerCase();
  if (studioStr.includes('ghibli') || studioStr.includes('disney') || studioStr.includes('pixar')) {
    return 'disney-channel';
  }
  if (studioStr.includes('trigger') || studioStr.includes('wit') || studioStr.includes('science saru')) {
    return 'netflix';
  }
  if (studioStr.includes('mappa') || studioStr.includes('khara') || studioStr.includes('kinema')) {
    return 'prime-video';
  }
  if (studioStr.includes('comix wave') || studioStr.includes('kyoto animation') || studioStr.includes('lidenfilms')) {
    return 'disney-hotstar';
  }
  if (haystack.includes('disney') || haystack.includes('pixar')) {
    return 'disney-channel';
  }
  if (haystack.includes('kids') || haystack.includes('western animation') || haystack.includes('cartoon')) {
    return 'cartoon-network';
  }

  const genresStr = Array.isArray(rawShow.genres) ? rawShow.genres.join(' ').toLowerCase() : String(rawShow.genres || '').toLowerCase();
  if (genresStr.includes('sci-fi') || genresStr.includes('mecha') || genresStr.includes('cyberpunk')) {
    return 'netflix';
  }
  if (genresStr.includes('thriller') || genresStr.includes('mystery') || genresStr.includes('psychological')) {
    return 'disney-hotstar';
  }
  if (mediaType === 'movie') {
    return 'prime-video';
  }
  return 'crunchyroll';
}

/**
 * Determine secondary affiliated networks using explicit tags and deterministic keyword rules.
 */
function detectAffiliatedNetworks(rawShow, primaryNetwork) {
  const set = new Set([primaryNetwork]);
  const haystack = [
    rawShow?.title,
    rawShow?.titleEnglish,
    rawShow?.titles?.english,
    rawShow?.studio,
    Array.isArray(rawShow?.genres) ? rawShow.genres.join(' ') : rawShow?.genres,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  if (Array.isArray(rawShow?.networks)) {
    for (const n of rawShow.networks) {
      const r = resolveNetworkId(n);
      if (r) set.add(r);
    }
  }

  for (const netId of Object.keys(NETWORK_KEYWORDS)) {
    if (netId !== primaryNetwork && NETWORK_KEYWORDS[netId].some((kw) => haystack.includes(kw))) {
      set.add(netId);
    }
  }

  if (normalizeMediaType(rawShow) === 'movie') {
    if (primaryNetwork === 'disney-hotstar' && (haystack.includes('jujutsu') || haystack.includes('demon slayer') || haystack.includes('one piece'))) {
      set.add('crunchyroll');
    }
    if (primaryNetwork === 'prime-video' && (haystack.includes('your name') || haystack.includes('suzume') || haystack.includes('weathering'))) {
      set.add('netflix');
    }
    if (primaryNetwork === 'disney-channel' && (haystack.includes('ghibli') || haystack.includes('spirited away') || haystack.includes('howl'))) {
      set.add('netflix');
    }
  }
  return Array.from(set);
}

function safeSelfHostedApiUrl(envVal, fallback) {
  const raw = String(envVal || '').trim();
  if (raw) {
    try {
      const parsed = new URL(raw);
      if (
        (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
        !/(?:^|\.)(?:railway\.app|vercel\.app)$/i.test(parsed.hostname)
      ) {
        return raw.replace(/\/+$/, '');
      }
    } catch {}
  }
  return fallback;
}

const PRIMARY_ANIVAULT_URL = safeSelfHostedApiUrl(
  typeof import.meta !== 'undefined' && import.meta.env?.VITE_ANIVAULT_API_URL,
  'https://api.anova.cc.cd'
);

export function isPlaceholderServerLabel(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return true;
  return /^(?:anivexa(?:\s+api)?\s+unknown|api\s+unknown|unknown(?:\s+(?:title|server|api|source|provider))?|loading(?:\s+anime)?\.{0,3}|anime\s+stream|untitled(?:\s+anime)?|anime\s*#?\s*\d+|title\s*#?\s*\d+|undefined|null|none|n\/a)$/i.test(s);
}

export function sanitizeServerLabel(rawOrObj, fallback = 'Server') {
  const obj = rawOrObj && typeof rawOrObj === 'object' ? rawOrObj : { name: rawOrObj };
  const candidates = [
    obj.name,
    obj.serverName,
    obj.server,
    obj.label,
    obj.provider,
    obj.source,
    obj.sourceApiName,
  ];
  for (const cand of candidates) {
    if (typeof cand !== 'string') continue;
    const stripped = cand
      .replace(/anivexa\s*api\s*unknown/gi, '')
      .replace(/\bunknown\b/gi, '')
      .replace(/\s*\(\s*\)\s*/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (stripped && !isPlaceholderServerLabel(stripped)) {
      if (/^anivexa:/i.test(stripped)) {
        const tok = stripped.split(':')[1] || '';
        const cleanTok = formatProviderToken(tok);
        if (cleanTok) return cleanTok;
      }
      return stripped;
    }
  }
  const token = formatProviderToken(obj.provider || obj.source || '');
  if (token) return token;
  if (fallback && !isPlaceholderServerLabel(fallback)) return fallback;
  return '';
}

function formatProviderToken(rawTok) {
  const clean = String(rawTok || '').trim().replace(/^ext:[^:]+:/i, '').replace(/^anivexa:/i, '').split(':')[0];
  if (!clean || isPlaceholderServerLabel(clean)) return '';
  const low = clean.toLowerCase();
  if (low === 'reanime') return 'ReAnime';
  if (low === 'animesalt') return 'AnimeSalt';
  if (low === 'kaa' || low === 'kickassanime') return 'KAA Stream';
  if (low === 'mmani') return 'MMani HD';
  if (low === 'animegg') return 'AnimeGG';
  if (low === 'animeheaven') return 'AnimeHeaven';
  if (low === 'anipm') return 'Ani.pm';
  if (low === 'animedunya') return 'AnimeDunya';
  if (low === 'megaplay') return 'MegaPlay';
  if (low === 'zokoanime') return 'ZokoAnime';
  if (low === 'desidub') return 'DesiDub';
  if (low === 'emnex') return 'Emnex';
  if (low === 'anikoto') return 'AniKoto';
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

function toSafeHttpUrl(val) {
  if (typeof val !== 'string') return '';
  const trimmed = val.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/api/')) {
    if (trimmed.includes('/api/anivault/proxy/') && !trimmed.includes('url=')) return '';
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {}
  return '';
}

function isBrokenUpstreamServerOrUrl(url, name = '', provider = '') {
  const lowUrl = String(url || '').trim().toLowerCase();
  const lowName = String(name || '').trim().toLowerCase();
  const lowProv = String(provider || '').trim().toLowerCase();
  if (
    lowUrl.includes('error=224003') ||
    lowUrl.includes('gdmirror') ||
    lowUrl.includes('gd_mirror') ||
    lowUrl.includes('gd-mirror') ||
    lowUrl.includes('drive.google') ||
    lowUrl.includes('docs.google') ||
    lowUrl.includes('cloudy') ||
    lowUrl.includes('upns') ||
    (lowUrl.includes('animeheaven.me') && /[?&](?:error\d*|bot)(?:=|$|&)/i.test(lowUrl)) ||
    /\.mpd(?:$|[?#])/i.test(lowUrl) ||
    (lowUrl.includes('/api/anivault/proxy/') && !lowUrl.includes('url='))
  ) {
    return true;
  }
  const combined = `${lowName} ${lowProv}`;
  if (/\b(anizone|pahenime|animenosub|animeonsen|gdmirror|gd_mirror|gd-mirror|upns|cloudy|kiwi stream)\b/i.test(combined)) {
    return true;
  }
  return false;
}

function isThumbnailSubtitleTrack(sub) {
  if (!sub) return true;
  const url = String(sub.url || sub.file || sub.src || '').toLowerCase();
  const label = String(sub.label || sub.lang || sub.language || sub.kind || '').toLowerCase();
  if (!url) return true;
  return (
    url.includes('thumbnails.vtt') ||
    url.includes('thumbnail') ||
    url.includes('/sprites') ||
    url.includes('sprite') ||
    url.includes('bif') ||
    label === 'thumbnails' ||
    label === 'thumbnail' ||
    label === 'metadata' ||
    label.includes('sprite')
  );
}

function filterValidSubtitlesClient(subs) {
  if (!Array.isArray(subs)) return [];
  const seen = new Set();
  return subs.filter((s) => {
    if (isThumbnailSubtitleTrack(s)) return false;
    const key = String(s.url || '').toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function normalizeProviderFormatKind(rawFmt) {
  const f = String(rawFmt || '').trim().toUpperCase();
  if (!f) return '';
  if (f.includes('MOVIE') || f === 'FILM') return 'MOVIE';
  if (f === 'TV' || f === 'SERIES' || f === 'ONA' || f === 'OVA' || f === 'SPECIAL' || f === 'TV_SHORT') return 'TV';
  return '';
}

function titlesMatchStrictly(expectedTitle, actualTitle, options = {}) {
  if (!expectedTitle || !actualTitle) return false;
  if (isPlaceholderTitle(expectedTitle) || isPlaceholderTitle(actualTitle)) return false;
  return strictTitleMatch(expectedTitle, actualTitle, options);
}

function matchesRequestedAnimeAndEp({ anilistId, malId, title, aliases, format, ep, payload }) {
  if (!payload || typeof payload !== 'object') return false;
  const pEp = payload.episode ?? payload.ep;
  if (pEp !== undefined && pEp !== null && pEp !== '') {
    const numEp = Number(pEp);
    if (Number.isFinite(numEp) && numEp > 0 && numEp !== ep) return false;
  }
  const pAl = payload.anilistId ?? payload.al_id;
  if (anilistId && pAl && Number(pAl) > 0 && Number(pAl) !== Number(anilistId)) return false;
  const pMal = payload.malId ?? payload.mal_id;
  if (malId && pMal && Number(pMal) > 0 && Number(pMal) !== Number(malId)) return false;

  const expFmtKind = normalizeProviderFormatKind(format);
  const pFmtKind = normalizeProviderFormatKind(payload.format || payload.mediaFormat || payload.type);
  if (expFmtKind && pFmtKind && expFmtKind !== pFmtKind) return false;

  // Preserve valid explicit canonical ID match even if provider returns title in another script/language
  if ((anilistId && pAl && Number(pAl) === Number(anilistId)) || (malId && pMal && Number(pMal) === Number(malId))) {
    return true;
  }

  const candidateExpectedTitles = [
    title,
    ...(Array.isArray(aliases) ? aliases : []),
  ].filter((t) => typeof t === 'string' && t.trim() && !isPlaceholderTitle(t));
  const candidatePayloadTitles = [
    payload.animeTitle,
    payload.title,
    payload.anime,
    payload.englishTitle,
    payload.romajiTitle,
    payload.japaneseTitle,
    ...(Array.isArray(payload.alternateTitles) ? payload.alternateTitles : []),
  ].filter((t) => typeof t === 'string' && t.trim() && !isPlaceholderTitle(t));

  if (candidateExpectedTitles.length > 0 && candidatePayloadTitles.length === 0) {
    return false;
  }
  if (candidateExpectedTitles.length > 0 && candidatePayloadTitles.length > 0) {
    const anyMatch = candidateExpectedTitles.some((et) =>
      candidatePayloadTitles.some((pt) =>
        titlesMatchStrictly(et, pt, { formatA: format, formatB: payload.format || payload.type })
      )
    );
    if (!anyMatch) {
      return false;
    }
  }
  return true;
}

function collectDownloadEntries(rawPayload, fallbackLabel = 'Download') {
  const results = [];
  const seen = new Set();
  const pushDl = (label, rawUrl, quality, serverName) => {
    const url = toSafeHttpUrl(rawUrl);
    if (!url || seen.has(url.toLowerCase())) return;
    seen.add(url.toLowerCase());
    results.push({
      label: String(label || fallbackLabel || 'Download').trim() || 'Download',
      url,
      quality: quality ? String(quality) : undefined,
      serverName: serverName ? String(serverName) : undefined,
    });
  };

  const walkDl = (node, keyHint = '', parentName = '', depth = 0) => {
    if (!node || depth > 6) return;
    if (typeof node === 'string') {
      if (keyHint.toLowerCase().includes('download') || keyHint.toLowerCase().includes('link')) {
        pushDl(parentName || fallbackLabel, node, undefined, parentName);
      }
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) walkDl(item, keyHint, parentName, depth + 1);
      return;
    }
    if (typeof node !== 'object') return;

    const curName = node.serverName || node.name || node.server || parentName;
    if (typeof node.downloadUrl === 'string') pushDl(node.downloadLabel || node.label || curName || fallbackLabel, node.downloadUrl, node.quality, curName);
    if (typeof node.download_url === 'string') pushDl(node.downloadLabel || node.label || curName || fallbackLabel, node.download_url, node.quality, curName);
    if (typeof node.download === 'string') pushDl(node.label || curName || fallbackLabel, node.download, node.quality, curName);
    if (typeof node.url === 'string' && keyHint.toLowerCase().includes('download')) {
      pushDl(node.label || node.quality || curName || fallbackLabel, node.url, node.quality, curName);
    }

    for (const [k, v] of Object.entries(node)) {
      const kLow = k.toLowerCase();
      if (kLow === 'download' || kLow === 'downloads' || kLow === 'downloadlinks' || kLow === 'links') {
        walkDl(v, 'download', curName, depth + 1);
      } else if (v && typeof v === 'object' && depth < 3) {
        walkDl(v, keyHint, curName, depth + 1);
      }
    }
  };

  walkDl(rawPayload);
  return results;
}

const CLIENT_LANGUAGE_SPECS = [
  { lang: 'japanese', category: 'sub', label: 'Japanese (Sub)', shortLabel: 'Sub', type: 'sub', aliases: ['japanese', 'jpn', 'ja', 'jp', 'sub', 'raw', 'orig', 'original'] },
  { lang: 'english', category: 'englishDub', label: 'English Dub', shortLabel: 'English', type: 'dub', aliases: ['english', 'eng', 'en', 'en-us', 'en-gb', 'englishdub', 'engdub'] },
  { lang: 'hindi', category: 'hindiDub', label: 'Hindi Dub', shortLabel: 'Hindi', type: 'dub', aliases: ['hindi', 'hin', 'hi', 'hi-in', 'hindidub', 'desidub'] },
  { lang: 'korean', category: 'koreanDub', label: 'Korean Dub', shortLabel: 'Korean', type: 'dub', aliases: ['korean', 'kor', 'ko', 'ko-kr', 'koreandub'] },
  { lang: 'tamil', category: 'tamilDub', label: 'Tamil Dub', shortLabel: 'Tamil', type: 'dub', aliases: ['tamil', 'tam', 'ta', 'ta-in', 'tamildub'] },
  { lang: 'telugu', category: 'teluguDub', label: 'Telugu Dub', shortLabel: 'Telugu', type: 'dub', aliases: ['telugu', 'tel', 'te', 'te-in', 'telugudub'] },
  { lang: 'malayalam', category: 'malayalamDub', label: 'Malayalam Dub', shortLabel: 'Malayalam', type: 'dub', aliases: ['malayalam', 'mal', 'ml', 'ml-in', 'malayalamdub'] },
  { lang: 'bengali', category: 'bengaliDub', label: 'Bengali Dub', shortLabel: 'Bengali', type: 'dub', aliases: ['bengali', 'bangla', 'ben', 'bn', 'bn-in', 'bn-bd', 'bengalidub', 'bangladub'] },
  { lang: 'marathi', category: 'marathiDub', label: 'Marathi Dub', shortLabel: 'Marathi', type: 'dub', aliases: ['marathi', 'mar', 'mr', 'mr-in', 'marathidub'] },
  { lang: 'kannada', category: 'kannadaDub', label: 'Kannada Dub', shortLabel: 'Kannada', type: 'dub', aliases: ['kannada', 'kan', 'kn', 'kn-in', 'kannadadub'] },
  { lang: 'punjabi', category: 'punjabiDub', label: 'Punjabi Dub', shortLabel: 'Punjabi', type: 'dub', aliases: ['punjabi', 'pan', 'pa', 'punjabidub'] },
  { lang: 'gujarati', category: 'gujaratiDub', label: 'Gujarati Dub', shortLabel: 'Gujarati', type: 'dub', aliases: ['gujarati', 'guj', 'gu', 'gujaratidub'] },
  { lang: 'spanish', category: 'spanishDub', label: 'Spanish Dub', shortLabel: 'Spanish', type: 'dub', aliases: ['spanish', 'espanol', 'español', 'latino', 'castellano', 'spa', 'es', 'es-la', 'es-es', 'es-419', 'spanishdub'] },
  { lang: 'portuguese', category: 'portugueseDub', label: 'Portuguese Dub', shortLabel: 'Portuguese', type: 'dub', aliases: ['portuguese', 'portugues', 'português', 'dublado', 'por', 'pt', 'pt-br', 'pt-pt', 'portuguesedub'] },
  { lang: 'french', category: 'frenchDub', label: 'French Dub', shortLabel: 'French', type: 'dub', aliases: ['french', 'francais', 'français', 'vf', 'fre', 'fra', 'fr', 'fr-fr', 'frenchdub'] },
  { lang: 'german', category: 'germanDub', label: 'German Dub', shortLabel: 'German', type: 'dub', aliases: ['german', 'deutsch', 'ger', 'deu', 'de', 'de-de', 'germandub'] },
  { lang: 'italian', category: 'italianDub', label: 'Italian Dub', shortLabel: 'Italian', type: 'dub', aliases: ['italian', 'italiano', 'ita', 'it', 'it-it', 'italiandub'] },
  { lang: 'russian', category: 'russianDub', label: 'Russian Dub', shortLabel: 'Russian', type: 'dub', aliases: ['russian', 'rus', 'ru', 'ru-ru', 'russiandub'] },
  { lang: 'arabic', category: 'arabicDub', label: 'Arabic Dub', shortLabel: 'Arabic', type: 'dub', aliases: ['arabic', 'ara', 'ar', 'ar-sa', 'arabicdub'] },
  { lang: 'chinese', category: 'chineseDub', label: 'Chinese Dub', shortLabel: 'Chinese', type: 'dub', aliases: ['chinese', 'mandarin', 'cantonese', 'chi', 'zho', 'zh', 'zh-cn', 'zh-tw', 'cmn', 'chinesedub'] },
  { lang: 'indonesian', category: 'indonesianDub', label: 'Indonesian Dub', shortLabel: 'Indonesian', type: 'dub', aliases: ['indonesian', 'bahasa', 'ind', 'id', 'id-id', 'indonesiandub'] },
  { lang: 'thai', category: 'thaiDub', label: 'Thai Dub', shortLabel: 'Thai', type: 'dub', aliases: ['thai', 'tha', 'th', 'th-th', 'thaidub'] },
  { lang: 'vietnamese', category: 'vietnameseDub', label: 'Vietnamese Dub', shortLabel: 'Vietnamese', type: 'dub', aliases: ['vietnamese', 'vie', 'vi', 'vi-vn', 'vietnamesedub'] },
  { lang: 'turkish', category: 'turkishDub', label: 'Turkish Dub', shortLabel: 'Turkish', type: 'dub', aliases: ['turkish', 'turkce', 'türkçe', 'tur', 'tr', 'turkishdub'] },
  { lang: 'polish', category: 'polishDub', label: 'Polish Dub', shortLabel: 'Polish', type: 'dub', aliases: ['polish', 'polski', 'pol', 'pl', 'polishdub'] },
  { lang: 'multi', category: 'multiAudio', label: 'Multi-Audio', shortLabel: 'Multi-Audio', type: 'dub', aliases: ['multi', 'multi-audio', 'multiaudio', 'multi-dub', 'multidub', 'dual-audio', 'dualaudio'] },
  { lang: 'unknown', category: 'unknownAudio', label: 'Unknown Audio', shortLabel: 'Unknown Audio', type: 'dub', aliases: ['unknown', 'unknownaudio', 'und', 'unverified', 'unspecified'] },
];

const CLIENT_SPEC_BY_ALIAS = new Map();
for (const sp of CLIENT_LANGUAGE_SPECS) {
  CLIENT_SPEC_BY_ALIAS.set(sp.lang.toLowerCase(), sp);
  CLIENT_SPEC_BY_ALIAS.set(sp.category.toLowerCase(), sp);
  for (const al of sp.aliases) CLIENT_SPEC_BY_ALIAS.set(al.toLowerCase(), sp);
}

const CLIENT_LONG_NAME_KEYWORDS = [
  { re: /\bhindi\b|\bdesidub\b/i, lang: 'hindi' },
  { re: /\btamil\b/i, lang: 'tamil' },
  { re: /\btelugu\b/i, lang: 'telugu' },
  { re: /\bmalayalam\b/i, lang: 'malayalam' },
  { re: /\bbengali\b|\bbangla\b/i, lang: 'bengali' },
  { re: /\bmarathi\b/i, lang: 'marathi' },
  { re: /\bkannada\b/i, lang: 'kannada' },
  { re: /\bpunjabi\b/i, lang: 'punjabi' },
  { re: /\bgujarati\b/i, lang: 'gujarati' },
  { re: /\bkorean\b/i, lang: 'korean' },
  { re: /\bspanish\b|\bespa[nñ]ol\b|\blatino\b|\bcastellano\b/i, lang: 'spanish' },
  { re: /\bportuguese\b|\bportugu[eê]s\b|\bdublado\b/i, lang: 'portuguese' },
  { re: /\bfrench\b|\bfran[cç]ais\b/i, lang: 'french' },
  { re: /\bgerman\b|\bdeutsch\b/i, lang: 'german' },
  { re: /\bitalian\b|\bitaliano\b/i, lang: 'italian' },
  { re: /\brussian\b/i, lang: 'russian' },
  { re: /\barabic\b/i, lang: 'arabic' },
  { re: /\bchinese\b|\bmandarin\b|\bcantonese\b/i, lang: 'chinese' },
  { re: /\bindonesian\b|\bbahasa\b/i, lang: 'indonesian' },
  { re: /\bthai\b/i, lang: 'thai' },
  { re: /\bvietnamese\b/i, lang: 'vietnamese' },
  { re: /\bturkish\b|\bt[uü]rk[cç]e\b/i, lang: 'turkish' },
  { re: /\bpolish\b|\bpolski\b/i, lang: 'polish' },
  { re: /\bmulti[-\s]?audio\b|\bdual[-\s]?audio\b|\bmulti[-\s]?dub\b/i, lang: 'multi' },
  { re: /\b(?:english|engdub|englishdub|en[-_](?:us|gb))\b/i, lang: 'english' },
  { re: /\bjapanese\b/i, lang: 'japanese' },
];

const CLIENT_CODE_KEYWORDS = [
  { re: /\b(hin|hindi)\b/i, lang: 'hindi' },
  { re: /\b(tam|tamil)\b/i, lang: 'tamil' },
  { re: /\b(tel|telugu)\b/i, lang: 'telugu' },
  { re: /\b(mal|malayalam)\b/i, lang: 'malayalam' },
  { re: /\b(ben|bengali|bangla)\b/i, lang: 'bengali' },
  { re: /\b(mar|marathi)\b/i, lang: 'marathi' },
  { re: /\b(kan|kannada)\b/i, lang: 'kannada' },
  { re: /\b(pan|punjabi)\b/i, lang: 'punjabi' },
  { re: /\b(guj|gujarati)\b/i, lang: 'gujarati' },
  { re: /\b(kor|korean)\b/i, lang: 'korean' },
  { re: /\b(spa|spanish)\b/i, lang: 'spanish' },
  { re: /\b(por|portuguese)\b/i, lang: 'portuguese' },
  { re: /\b(fre|fra|french)\b/i, lang: 'french' },
  { re: /\b(ger|deu|german)\b/i, lang: 'german' },
  { re: /\b(ita|italian)\b/i, lang: 'italian' },
  { re: /\b(rus|russian)\b/i, lang: 'russian' },
  { re: /\b(ara|arabic)\b/i, lang: 'arabic' },
  { re: /\b(chi|zho|chinese)\b/i, lang: 'chinese' },
  { re: /\b(ind|indonesian|bahasa)\b/i, lang: 'indonesian' },
  { re: /\b(tha|thai)\b/i, lang: 'thai' },
  { re: /\b(vie|vietnamese)\b/i, lang: 'vietnamese' },
  { re: /\b(tur|turkish|t[uü]rk[cç]e)\b/i, lang: 'turkish' },
  { re: /\b(pol|polish|polski)\b/i, lang: 'polish' },
  { re: /\b(eng|english|englishdub|engdub|en[-_](?:us|gb))\b/i, lang: 'english' },
  { re: /\b(jpn|japanese)\b/i, lang: 'japanese' },
];

export function getClientLanguageSpec(token) {
  const trimmed = String(token || '').trim().toLowerCase();
  const alphaRaw = trimmed.replace(/[^a-z0-9]/g, '');
  if (!alphaRaw || alphaRaw === 'dub' || alphaRaw === 'dubbed' || alphaRaw === 'isdub' || alphaRaw === 'hasdub' || alphaRaw === 'unknown' || alphaRaw === 'unknownaudio') {
    return CLIENT_SPEC_BY_ALIAS.get('unknown');
  }
  if (trimmed === 'sub') return CLIENT_SPEC_BY_ALIAS.get('japanese');
  if (CLIENT_SPEC_BY_ALIAS.has(trimmed)) return CLIENT_SPEC_BY_ALIAS.get(trimmed);
  const noDub = trimmed.replace(/[\s_-]*dub$/i, '').trim();
  if (noDub && CLIENT_SPEC_BY_ALIAS.has(noDub)) return CLIENT_SPEC_BY_ALIAS.get(noDub);
  const baseTag = trimmed.split(/[-_]/)[0];
  if (baseTag && CLIENT_SPEC_BY_ALIAS.has(baseTag)) return CLIENT_SPEC_BY_ALIAS.get(baseTag);
  const clean = (noDub || trimmed).replace(/[^a-z0-9]/g, '') || 'unknown';
  if (clean === 'unknown' || clean === 'dub' || clean === 'dubbed') return CLIENT_SPEC_BY_ALIAS.get('unknown');
  const root = clean.charAt(0).toUpperCase() + clean.slice(1);
  return { lang: clean, category: `${clean}Dub`, label: `${root} Dub`, shortLabel: root, type: 'dub', aliases: [clean] };
}

export function getClientDubLabel(categoryOrLang) {
  const low = String(categoryOrLang || '').trim().toLowerCase();
  if (low === 'embed' || low === 'embeds' || low === 'iframe') return 'Embed';
  if (low === 'sub' || low === 'japanese' || low === 'jpn' || low === 'ja') return 'Japanese (Sub)';
  return getClientLanguageSpec(low).label;
}

export function sortClientDubCategories(keys) {
  const order = CLIENT_LANGUAGE_SPECS.map((s) => s.category);
  return [...keys].sort((a, b) => {
    const ia = order.indexOf(a);
    const ib = order.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b);
  });
}

export function buildClientDubGroups(categories = {}) {
  const keys = Object.keys(categories || {}).filter(
    (k) => k !== 'embed' && k !== 'hls' && k !== 'raw' && Array.isArray(categories[k]) && categories[k].length > 0
  );
  return sortClientDubCategories(keys).map((cat) => {
    const sp = getClientLanguageSpec(cat);
    return {
      category: cat,
      lang: sp.lang,
      label: sp.label,
      shortLabel: sp.shortLabel,
      type: sp.type,
      count: categories[cat].length,
    };
  });
}

function extractUrlLangHint(urlStr) {
  if (typeof urlStr !== 'string' || !urlStr) return '';
  const qIdx = urlStr.indexOf('?');
  if (qIdx === -1) return '';
  try {
    const sp = new URLSearchParams(urlStr.slice(qIdx + 1));
    return (sp.get('preferLang') || sp.get('lang') || sp.get('audio') || sp.get('dub') || '').trim();
  } catch {
    return '';
  }
}

export function detectLanguageAndCategory(raw, hintCategory = '', defaultType = 'dub') {
  const obj = raw && typeof raw === 'object' ? raw : { name: String(raw || '') };
  const rawCat = String(obj.category || hintCategory || '').trim();
  const lowCat = rawCat.toLowerCase();
  const rawName = String(obj.name || obj.serverName || obj.server || obj.label || obj.title || '').trim();
  const lowName = rawName.toLowerCase();
  const rawTypeField = String(obj.type || '').trim().toLowerCase();
  const urlLang = extractUrlLangHint(obj.hlsProxyUrl || obj.streamUrl || obj.url);

  const explicitRawCategory = lowCat === 'raw' || rawTypeField === 'raw';
  if (explicitRawCategory) {
    const rawLang = String(obj.lang || obj.audioLanguage || obj.audioLang || '').trim().toLowerCase() || 'unknown';
    return {
      lang: rawLang,
      category: 'raw',
      langCategory: 'raw',
      label: 'RAW',
      langLabel: 'RAW',
      shortLabel: 'RAW',
      type: 'raw',
      isEmbed: String(obj.playbackType || obj.playbackMode || '').toLowerCase() === 'iframe',
    };
  }

  const explicitEmbedCategory =
    lowCat === 'embed' ||
    lowCat === 'embeds' ||
    lowCat === 'iframe' ||
    lowCat === 'iframes' ||
    lowName.includes('babastream');
  const isIframePlayback =
    String(obj.playbackType || obj.playbackMode || '').toLowerCase() === 'iframe';

  const audioTrackText =
    typeof obj.audioTrack === 'string' && obj.audioTrack.trim() && !/^\d+$/.test(obj.audioTrack.trim())
      ? obj.audioTrack.trim()
      : '';
  const safeAudioLabel =
    typeof obj.audioLabel === 'string' && obj.audioLabel.trim() && obj.audioLabel.trim().toLowerCase() !== 'original'
      ? obj.audioLabel.trim()
      : '';

  const explicitFields = [
    obj.audioLanguage,
    obj.audioLang,
    obj.languageCode,
    obj.lang,
    obj.language,
    obj.detectedLanguage,
    obj.locale,
    safeAudioLabel,
    obj.audio,
    obj.audioType,
    obj.dub,
    obj.dubGroup,
    audioTrackText,
    obj.version,
    urlLang,
    obj.category,
    hintCategory,
    obj.tag,
  ];

  const UNKNOWN_TOKENS = new Set(['unknown', 'unknownaudio', 'unverified', 'und', 'unspecified']);
  const NON_LANG_WORD_RE =
    /^(server|auto|ready|stream|backup|unknown|und|unverified|unspecified|external|direct|none|null|default|audio|original|orig|raw|embed|embeds|iframe|iframes|hls|mp4|video|track|main|standard|hd|sd)$/i;

  let spec = null;
  let explicitUnknown = false;
  for (const field of explicitFields) {
    if (typeof field !== 'string' || !field.trim()) continue;
    const trimmed = field.trim().toLowerCase();
    if (['hls', 'mp4', 'iframe', 'embed', 'embeds', 'dub', 'sub'].includes(trimmed)) continue;
    if (UNKNOWN_TOKENS.has(trimmed)) {
      explicitUnknown = true;
      continue;
    }
    if (CLIENT_SPEC_BY_ALIAS.has(trimmed)) {
      spec = CLIENT_SPEC_BY_ALIAS.get(trimmed);
      break;
    }
    const baseTag = trimmed.split(/[-_\s]/)[0];
    if (baseTag && CLIENT_SPEC_BY_ALIAS.has(baseTag)) {
      spec = CLIENT_SPEC_BY_ALIAS.get(baseTag);
      break;
    }
    for (const { re, lang } of CLIENT_CODE_KEYWORDS) {
      if (re.test(trimmed)) {
        spec = getClientLanguageSpec(lang);
        break;
      }
    }
    if (spec) break;
    if (/^[a-z]{3,20}(?:-[a-z0-9]{2,4})?$/i.test(trimmed) && !NON_LANG_WORD_RE.test(trimmed)) {
      spec = getClientLanguageSpec(trimmed);
      break;
    }
  }

  if (!spec) {
    const haystack = [
      rawName,
      safeAudioLabel,
      obj.audioLang,
      obj.audioLanguage,
      obj.detectedLanguage,
      audioTrackText,
      obj.tag,
      obj.dubGroup,
      obj.version,
      obj.dub,
      obj.audio,
      obj.provider,
    ]
      .filter((v) => typeof v === 'string' && v.trim())
      .join(' ');
    for (const { re, lang } of CLIENT_LONG_NAME_KEYWORDS) {
      if (re.test(haystack)) {
        spec = getClientLanguageSpec(lang);
        break;
      }
    }
    if (!spec) {
      for (const { re, lang } of CLIENT_CODE_KEYWORDS) {
        if (re.test(haystack)) {
          spec = getClientLanguageSpec(lang);
          break;
        }
      }
    }
  }

  const hasMultiAudioSignal = Boolean(
    obj.isMultiAudio === true ||
    obj.multilingual === true ||
    (Array.isArray(obj.audioLanguages) && obj.audioLanguages.length > 1) ||
    lowCat === 'multiaudio' ||
    lowCat === 'multidub' ||
    lowCat === 'multi'
  );
  if (!spec && hasMultiAudioSignal) {
    spec = CLIENT_SPEC_BY_ALIAS.get('multi');
  }

  if (!spec) {
    const audioTok = String(obj.audio || obj.audioType || rawTypeField || lowCat || '').toLowerCase();
    const isExplicitEnglishDubHint =
      audioTok === 'englishdub' ||
      audioTok === 'engdub' ||
      lowCat === 'englishdub';
    const isGenericDubHint =
      obj.isDub === true ||
      obj.dub === true ||
      audioTok === 'dub' ||
      audioTok === 'dubbed' ||
      lowCat === 'dub' ||
      lowCat === 'dubbed' ||
      /\(dub\)/i.test(rawName);
    const hasAnyDubHint = isExplicitEnglishDubHint || isGenericDubHint;
    const isSubHint = audioTok === 'sub' || audioTok === 'raw' || lowCat === 'sub' || /\(sub\)/i.test(rawName);
    if (explicitUnknown) spec = CLIENT_SPEC_BY_ALIAS.get('unknown');
    else if (isSubHint && !hasAnyDubHint) spec = CLIENT_SPEC_BY_ALIAS.get('japanese');
    else if (isExplicitEnglishDubHint) spec = CLIENT_SPEC_BY_ALIAS.get('english');
    else if (isGenericDubHint) spec = CLIENT_SPEC_BY_ALIAS.get('unknown');
    else if (defaultType === 'sub') spec = CLIENT_SPEC_BY_ALIAS.get('japanese');
    else spec = CLIENT_SPEC_BY_ALIAS.get('unknown');
  }

  const hasConcreteAudioCategory =
    spec.lang !== 'unknown' &&
    (spec.lang === 'multi' ||
      spec.category === 'multiAudio' ||
      spec.category.endsWith('Dub') ||
      spec.category === 'sub');

  const isEmbed =
    explicitEmbedCategory ||
    (isIframePlayback && !hasConcreteAudioCategory && !lowCat.endsWith('dub') && lowCat !== 'sub' && lowCat !== 'multiaudio');

  return {
    lang: spec.lang,
    category: isEmbed ? 'embed' : spec.category,
    langCategory: spec.category,
    label: isEmbed ? 'Embed' : spec.label,
    langLabel: spec.label,
    shortLabel: spec.shortLabel,
    type: spec.type,
    isEmbed,
  };
}

/**
 * Recursively collect EVERY server, dub option, embed server, and download link from nested API responses
 * without dropping ANY language, slicing, or overwriting entries.
 */
export function extractNormalizedServers(payload, options = {}) {
  const defaultType = options.type === 'sub' ? 'sub' : 'dub';
  const collected = [];
  const allDownloads = collectDownloadEntries(payload);
  const seenExactKeys = new Set();

  const classifyEntry = (raw, hintCategory) => {
    const cleanedName = sanitizeServerLabel(raw, '');
    const rawCat = String(raw.category || hintCategory || '').trim().toLowerCase();
    const rawProvCheck = String(raw.provider || raw.source || '').trim();

    const embedUrl = toSafeHttpUrl(raw.embedUrl || raw.embed_url || (rawCat === 'embed' ? raw.url : ''));
    const hlsOrDirect = toSafeHttpUrl(raw.hlsProxyUrl || raw.streamUrl || raw.m3u8 || raw.mp4ProxyUrl || raw.mp4 || raw.url);
    const streamUrl = hlsOrDirect || embedUrl || '';

    if (isBrokenUpstreamServerOrUrl(streamUrl, cleanedName, rawProvCheck)) {
      return null;
    }

    const hasResolvableBackendId = Boolean(
      raw.isAv ||
      (!isPlaceholderServerLabel(raw.provider) && raw.provider)
    );
    if (!streamUrl && !hasResolvableBackendId) {
      return null;
    }

    const explicitPlayback = String(raw.playbackType || raw.playbackMode || '').trim().toLowerCase();
    const playbackType =
      rawCat === 'embed' ||
      rawCat === 'embeds' ||
      rawCat === 'iframe' ||
      cleanedName.toLowerCase().includes('babastream') ||
      explicitPlayback === 'iframe'
        ? 'iframe'
        : explicitPlayback === 'mp4'
        ? 'mp4'
        : explicitPlayback === 'hls'
        ? 'hls'
        : !raw.m3u8 && !raw.hlsProxyUrl && !raw.mp4 && !raw.mp4ProxyUrl && !raw.streamUrl && Boolean(embedUrl)
        ? 'iframe'
        : hlsOrDirect && hlsOrDirect.toLowerCase().includes('.mp4')
        ? 'mp4'
        : 'hls';

    const detected = detectLanguageAndCategory(
      { ...raw, name: cleanedName, streamUrl: hlsOrDirect || embedUrl || '' },
      hintCategory,
      defaultType
    );

    const displayName =
      cleanedName ||
      (detected.isEmbed ? 'Embed Server' : `${detected.shortLabel} Server`);
    if (isPlaceholderServerLabel(displayName)) {
      return null;
    }

    const dls = collectDownloadEntries(raw, displayName || 'Download');
    const primaryDownload = dls[0]?.url || toSafeHttpUrl(raw.downloadUrl || raw.download_url || raw.download) || null;
    const provider = !isPlaceholderServerLabel(rawProvCheck) ? rawProvCheck : displayName;
    const id = String(raw.id || `${detected.category}-${displayName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${collected.length}`);

    return {
      ...raw,
      id,
      name: displayName,
      category: detected.category,
      lang: detected.lang,
      type: detected.type,
      provider,
      playbackType,
      streamUrl,
      embedUrl: embedUrl || (playbackType === 'iframe' ? streamUrl : null),
      downloadUrl: primaryDownload,
      downloads: dls.length > 0 ? dls : primaryDownload ? [{ label: 'Download', url: primaryDownload }] : [],
      status: raw.status || 'ready',
    };
  };

  const pushUnique = (item) => {
    if (!item || !item.name || isPlaceholderServerLabel(item.name)) return;
    const normLang = String(item.lang || item.audioLanguage || item.audioLang || '').trim().toLowerCase();
    const normTrack =
      item.audioTrack !== undefined && item.audioTrack !== null
        ? String(item.audioTrack).trim().toLowerCase()
        : '';
    const dedupKey = [
      item.category,
      item.playbackType,
      item.name.trim().toLowerCase(),
      item.provider.trim().toLowerCase(),
      normLang,
      normTrack,
      String(item.streamUrl || item.embedUrl || '').trim().toLowerCase(),
    ].join('::');

    if (seenExactKeys.has(dedupKey)) return;
    seenExactKeys.add(dedupKey);
    collected.push(item);
  };

  const walk = (node, hintCategory = '', depth = 0) => {
    if (!node || depth > 7) return;
    if (Array.isArray(node)) {
      for (const item of node) {
        if (typeof item === 'string') {
          const safeUrl = toSafeHttpUrl(item);
          if (safeUrl) {
            pushUnique(classifyEntry({ name: hintCategory === 'embed' ? 'Embed Server' : 'Stream Server', url: safeUrl }, hintCategory));
          } else if (item.trim() && !isPlaceholderServerLabel(item.trim())) {
            pushUnique(classifyEntry({ name: item.trim() }, hintCategory));
          }
        } else {
          walk(item, hintCategory, depth + 1);
        }
      }
      return;
    }
    if (typeof node !== 'object') return;

    const looksLikeServer =
      typeof node.name === 'string' ||
      typeof node.serverName === 'string' ||
      typeof node.server === 'string' ||
      typeof node.sourceId === 'string' ||
      typeof node.streamUrl === 'string' ||
      typeof node.hlsProxyUrl === 'string' ||
      typeof node.m3u8 === 'string' ||
      typeof node.embedUrl === 'string';

    if (looksLikeServer) {
      pushUnique(classifyEntry(node, hintCategory));
    }

    for (const [k, v] of Object.entries(node)) {
      if (!v || typeof v !== 'object') continue;
      const kLow = k.toLowerCase();
      if (/^(embed|embeds|iframe|iframes)$/i.test(kLow)) {
        walk(v, 'embed', depth + 1);
      } else if (kLow === 'raw') {
        walk(v, 'raw', depth + 1);
      } else if (/^(hls|servers|sources|streams|availableservers|links|data|categories|results|mirrors|videosources|backupservers|bycategory)$/i.test(kLow)) {
        walk(v, hintCategory, depth + 1);
      } else if (CLIENT_SPEC_BY_ALIAS.has(kLow) || /dub$/i.test(kLow)) {
        walk(v, getClientLanguageSpec(kLow).category, depth + 1);
      }
    }
  };

  walk(payload);

  // Build dynamic category buckets without dropping ANY language
  const categories = {
    sub: [],
    englishDub: [],
    hindiDub: [],
    koreanDub: [],
    embed: [],
  };
  const bucketSeen = new Map();
  const pushToBucket = (catKey, entry) => {
    if (!categories[catKey]) categories[catKey] = [];
    if (!bucketSeen.has(catKey)) bucketSeen.set(catKey, new Set());
    const normLang = String(entry.lang || entry.audioLanguage || entry.audioLang || '').trim().toLowerCase();
    const normTrack =
      entry.audioTrack !== undefined && entry.audioTrack !== null
        ? String(entry.audioTrack).trim().toLowerCase()
        : '';
    const ek = `${entry.name.trim().toLowerCase()}::${String(entry.provider || '').trim().toLowerCase()}::${String(entry.playbackType || '')}::${normLang}::${normTrack}::${String(entry.embedUrl || entry.streamUrl || '').trim().toLowerCase()}`;
    if (bucketSeen.get(catKey).has(ek)) return;
    bucketSeen.get(catKey).add(ek);
    categories[catKey].push(entry);
  };

  for (const entry of collected) {
    pushToBucket(entry.category, entry);
    // Also surface language-tagged embeds / sub entries inside their true dub bucket without promoting generic language-less embeds
    const isGenericEmbed =
      entry.category === 'embed' &&
      (String(entry.provider || '').includes(':embed:generic') ||
        (!entry.lang && !entry.type));
    if (isGenericEmbed) continue;

    const detected = detectLanguageAndCategory({
      name: entry.name,
      lang: entry.lang,
      tag: entry.tag,
      category: entry.category === 'embed' ? '' : entry.category,
      streamUrl: entry.streamUrl,
    }, '', entry.type === 'sub' ? 'sub' : 'dub');
    if (detected.langCategory !== 'sub' && detected.langCategory !== entry.category) {
      if (!(entry.category === 'sub' && detected.lang === 'japanese')) {
        pushToBucket(detected.langCategory, {
          ...entry,
          category: detected.langCategory,
          lang: detected.lang,
          type: 'dub',
        });
      }
    }
  }

  const embedRaw = collected.filter((s) => s.category === 'embed' || s.playbackType === 'iframe' || (Boolean(s.embedUrl) && !s.streamUrl));
  const embedUnique = [];
  const embedKeys = new Set();
  for (const eItem of embedRaw) {
    const ek = `${eItem.name.trim().toLowerCase()}::${String(eItem.embedUrl || eItem.streamUrl || '').trim().toLowerCase()}`;
    if (!embedKeys.has(ek)) {
      embedKeys.add(ek);
      embedUnique.push(eItem);
    }
  }
  categories.embed = embedUnique;
  const hls = collected.filter(
    (s) => s.category !== 'embed' && s.category !== 'raw' && s.playbackType !== 'iframe' && s.playbackType !== 'mp4'
  );

  const dubGroups = buildClientDubGroups(categories);
  const availableDubs = dubGroups.map((g) => g.category);

  return {
    all: collected,
    ...categories,
    hls,
    embed: embedUnique,
    downloads: allDownloads,
    hasSub: (categories.sub || []).length > 0,
    hasEnglishDub: (categories.englishDub || []).length > 0,
    hasHindiDub: (categories.hindiDub || []).length > 0,
    hasKoreanDub: (categories.koreanDub || []).length > 0,
    hasEmbed: embedUnique.length > 0,
    availableDubs,
    dubGroups,
  };
}

/**
 * Accurate multi-signal Hindi Dub availability detector across metadata, tracks, servers, and episodes.
 */
export function detectHindiAvailability(rawShow, extractedServers = null) {
  if (!rawShow || typeof rawShow !== 'object') return Boolean(extractedServers?.hasHindiDub);
  if (rawShow.hindiAvailable === true || rawShow.hasHindiDub === true || rawShow.categories?.['hindi-dubbed'] === true) {
    return true;
  }
  if (extractedServers?.hasHindiDub) return true;
  if (/\bhindi\b/i.test(String(rawShow.language || ''))) return true;

  const tracks = Array.isArray(rawShow.audioTracks) ? rawShow.audioTracks : Array.isArray(rawShow.availableLanguages) ? rawShow.availableLanguages : [];
  if (tracks.some((t) => /\b(hi|hin|hindi)\b/i.test(String(typeof t === 'string' ? t : t?.lang || t?.code || t?.name || '')))) {
    return true;
  }

  if (Array.isArray(rawShow.episodes)) {
    for (const ep of rawShow.episodes) {
      if (ep?.hindiAvailable === true || ep?.hasHindiDub === true) return true;
      if (ep?.videoSources?.hindi_dub?.url || ep?.videoSources?.hindi?.url) return true;
      const epServers = extractNormalizedServers(ep);
      if (epServers.hasHindiDub) return true;
    }
  }

  const rootServers = extractNormalizedServers(rawShow);
  return rootServers.hasHindiDub;
}

/**
 * Normalize an external episode entry preserving ALL servers, dubs, embeds, and download links.
 */
export function normalizeEpisode(rawEp, index = 0, fallbackServer = 'AniVault') {
  if (!rawEp || typeof rawEp !== 'object') {
    const num = index + 1;
    return {
      number: num,
      title: `Episode ${num}`,
      streamUrl: '',
      server: fallbackServer,
      playbackType: 'hls',
      servers: [],
      downloads: [],
    };
  }
  const num = Number(rawEp.number ?? rawEp.episodeNumber ?? rawEp.ep ?? index + 1) || index + 1;
  const extracted = extractNormalizedServers(rawEp);
  const streamUrl = String(
    rawEp.streamUrl ||
      rawEp.hlsProxyUrl ||
      rawEp.m3u8 ||
      rawEp.mp4ProxyUrl ||
      rawEp.mp4 ||
      rawEp.embedUrl ||
      rawEp.url ||
      rawEp.videoSources?.hindi_dub?.url ||
      rawEp.videoSources?.eng_dub?.url ||
      rawEp.videoSources?.sub?.url ||
      extracted.all[0]?.streamUrl ||
      ''
  ).trim();

  let playbackType = rawEp.playbackType || rawEp.playbackMode || '';
  if (!playbackType && streamUrl) {
    const lower = streamUrl.toLowerCase();
    if (lower.includes('.m3u8') || lower.includes('/proxy/hls')) playbackType = 'hls';
    else if (lower.includes('.mp4') || lower.includes('/proxy/video')) playbackType = 'mp4';
    else playbackType = 'iframe';
  }

  const downloads = extracted.downloads;
  const primaryDownload = downloads[0]?.url || toSafeHttpUrl(rawEp.downloadUrl || rawEp.download) || null;

  return {
    ...rawEp,
    number: num,
    episodeNumber: num,
    title: String(rawEp.title || `Episode ${num}`),
    streamUrl,
    server: sanitizeServerLabel(rawEp, extracted.all[0]?.name || fallbackServer) || fallbackServer,
    playbackType: playbackType || 'hls',
    language: rawEp.language ? String(rawEp.language) : undefined,
    subtitles: Array.isArray(rawEp.subtitles) ? rawEp.subtitles : [],
    servers: extracted.all,
    serverCategories: {
      ...Object.fromEntries(
        Object.entries(extracted).filter(([k, v]) => Array.isArray(v) && k !== 'all' && k !== 'downloads' && k !== 'availableDubs' && k !== 'dubGroups')
      ),
      sub: extracted.sub || [],
      englishDub: extracted.englishDub || [],
      hindiDub: extracted.hindiDub || [],
      koreanDub: extracted.koreanDub || [],
      embed: extracted.embed || [],
      hls: extracted.hls || [],
    },
    availableDubs: extracted.availableDubs || [],
    dubGroups: extracted.dubGroups || [],
    hindiAvailable: extracted.hasHindiDub || Boolean(rawEp.hindiAvailable || /\bhindi\b/i.test(String(rawEp.language || ''))),
    koreanAvailable: extracted.hasKoreanDub || Boolean(rawEp.koreanAvailable || /\b(korean|kor)\b/i.test(String(rawEp.language || ''))),
    downloadUrl: primaryDownload,
    downloads,
  };
}

function buildLanguageLabel(rawShow) {
  if (rawShow?.language && typeof rawShow.language === 'string' && rawShow.language.trim()) {
    return rawShow.language.trim();
  }
  if (Array.isArray(rawShow?.dubGroups) && rawShow.dubGroups.length > 0) {
    const labels = rawShow.dubGroups.map((g) => g.label || getClientDubLabel(g.category)).filter(Boolean);
    if (labels.length > 0) return labels.join(' / ');
  }
  const parts = [];
  if (rawShow?.subAvailable !== false) parts.push('Sub');
  if (rawShow?.dubAvailable === true) parts.push('English Dub');
  if (detectHindiAvailability(rawShow)) parts.push('Hindi Dub');
  if (rawShow?.koreanAvailable === true) parts.push('Korean Dub');
  if (Array.isArray(rawShow?.availableDubs)) {
    for (const cat of rawShow.availableDubs) {
      const lbl = getClientDubLabel(cat);
      if (lbl && !parts.includes(lbl)) parts.push(lbl);
    }
  }
  return parts.length > 0 ? parts.join(' / ') : 'Sub';
}

/**
 * Standardize any external API show response into the exact internal schema:
 * { id, title, poster, type ('movie' | 'series'), network, language, episodes: [{ number, title, streamUrl, server }] }
 */
export function normalizeShow(rawShow, providerId = 'anivault', providerName = 'AnOvA Live API', liveLangIndex = null) {
  if (!rawShow || typeof rawShow !== 'object') return null;

  const id = String(rawShow.id || rawShow.anilistId || rawShow.al_id || rawShow.malId || rawShow.mal_id || '').trim();
  const title = String(
    rawShow.titleEnglish ||
      rawShow.titles?.english ||
      rawShow.title ||
      rawShow.titles?.romaji ||
      rawShow.name ||
      ''
  ).trim();
  if (!id || !title || isPlaceholderServerLabel(title) || title.startsWith('Image ')) {
    return null;
  }

  const rawPoster = rawShow.images?.poster || rawShow.poster || rawShow.coverImage?.extraLarge || rawShow.coverImage?.large || rawShow.image || '';
  const rawBanner = rawShow.images?.banner || rawShow.banner || rawShow.bannerImage || rawPoster;
  const poster = sanitizePosterUrl(rawPoster, title, id);
  const banner = sanitizeBannerUrl(rawBanner, poster, title, id);
  const type = normalizeMediaType(rawShow);

  const rawEpisodes = Array.isArray(rawShow.episodes)
    ? rawShow.episodes
    : Array.isArray(rawShow.episodeList)
    ? rawShow.episodeList
    : [];
  const episodes = rawEpisodes.map((ep, idx) => normalizeEpisode(ep, idx, providerName));
  const episodesCount =
    typeof rawShow.episodes === 'number'
      ? rawShow.episodes
      : Number(rawShow.episodesCount || rawShow.episodes_count || episodes.length || (type === 'movie' ? 1 : 12));

  // Cross-tag real audio availability against verified ReNime Hindi / English / network sets
  const matchKeys = [
    normalizeLangMatchKey(title),
    normalizeLangMatchKey(rawShow.romajiTitle || rawShow.titles?.romaji),
    normalizeLangMatchKey(rawShow.titleEnglish || rawShow.titles?.english),
  ].filter((k) => k.length >= 2);

  const inHindiIndex = Boolean(liveLangIndex?.hindiSet && matchKeys.some((k) => liveLangIndex.hindiSet.has(k)));
  const inEnglishIndex = Boolean(liveLangIndex?.englishSet && matchKeys.some((k) => liveLangIndex.englishSet.has(k)));
  const inHungamaIndex = Boolean(liveLangIndex?.hungamaSet && matchKeys.some((k) => liveLangIndex.hungamaSet.has(k)));
  const inSonyYayIndex = Boolean(liveLangIndex?.sonyYaySet && matchKeys.some((k) => liveLangIndex.sonyYaySet.has(k)));

  const resolvedHindiAvailable = Boolean(detectHindiAvailability({ ...rawShow, episodes }) || inHindiIndex);
  const langStrLower = String(rawShow.language || '').toLowerCase();
  const resolvedDubAvailable =
    rawShow.dubAvailable === true ||
    inEnglishIndex ||
    /\b(english|eng\s*dub|multi[\s-]*audio)\b/i.test(langStrLower)
      ? true
      : rawShow.dubAvailable === false
      ? false
      : undefined;

  let network = detectNetwork(rawShow);
  if (inHungamaIndex && (!rawShow.network || rawShow.network === 'crunchyroll')) {
    network = 'hungama';
  } else if (inSonyYayIndex && (!rawShow.network || rawShow.network === 'crunchyroll')) {
    network = 'sony-yay';
  }
  const networks = detectAffiliatedNetworks(rawShow, network);
  if (inHungamaIndex && !networks.includes('hungama')) networks.push('hungama');
  if (inSonyYayIndex && !networks.includes('sony-yay')) networks.push('sony-yay');

  const language = buildLanguageLabel({
    ...rawShow,
    hindiAvailable: resolvedHindiAvailable,
    dubAvailable: resolvedDubAvailable,
    episodes,
  });

  const rawStudios = Array.isArray(rawShow.studios)
    ? rawShow.studios.map((s) => (typeof s === 'string' ? s : s?.name)).filter(Boolean)
    : (rawShow.studio ? [String(rawShow.studio)] : []);
  const director =
    rawShow.director ||
    (Array.isArray(rawShow.directors) && rawShow.directors[0]
      ? (typeof rawShow.directors[0] === 'string' ? rawShow.directors[0] : rawShow.directors[0]?.name)
      : undefined) ||
    undefined;

  return {
    id,
    title,
    romajiTitle: rawShow.romajiTitle || rawShow.titles?.romaji || undefined,
    japaneseTitle: rawShow.japaneseTitle || rawShow.titles?.native || undefined,
    poster,
    banner,
    type,
    format: type === 'movie' ? 'MOVIE' : (rawShow.format || 'TV'),
    network,
    networks,
    language,
    episodes,
    episodesCount,
    rating: rawShow.rating ? String(rawShow.rating) : undefined,
    year: rawShow.year || rawShow.seasonYear || rawShow.season_year,
    season_year: rawShow.season_year || rawShow.seasonYear || rawShow.year,
    season: rawShow.season || rawShow.premiered || undefined,
    duration: rawShow.duration || rawShow.episodeDuration || rawShow.runtime || undefined,
    genres: Array.isArray(rawShow.genres) ? rawShow.genres : [],
    studio: rawStudios[0] || rawShow.studio || undefined,
    studios: rawStudios.length > 0 ? rawStudios : undefined,
    director,
    relations: Array.isArray(rawShow.relations) ? rawShow.relations : undefined,
    watchOrder: Array.isArray(rawShow.watchOrder) ? rawShow.watchOrder : (Array.isArray(rawShow.relations) ? rawShow.relations : undefined),
    recommendations: Array.isArray(rawShow.recommendations) ? rawShow.recommendations : undefined,
    status: rawShow.status || (type === 'movie' ? 'Completed' : 'Streaming'),
    description: rawShow.description || rawShow.synopsis || '',
    anilistId: rawShow.anilistId || rawShow.al_id,
    al_id: rawShow.al_id || rawShow.anilistId,
    malId: rawShow.malId || rawShow.mal_id,
    mal_id: rawShow.mal_id || rawShow.malId,
    subAvailable: rawShow.subAvailable !== undefined ? Boolean(rawShow.subAvailable) : true,
    dubAvailable: resolvedDubAvailable,
    hindiAvailable: resolvedHindiAvailable,
    koreanAvailable: Boolean(rawShow.koreanAvailable || /\b(korean|kor)\b/i.test(String(rawShow.language || ''))),
    categories: rawShow.categories || {},
    provider: rawShow.provider,
    renimeProvider: rawShow.renimeProvider,
    providerId: rawShow.providerId || providerId,
    providerName: rawShow.providerName || providerName,
    source: rawShow.source || providerId,
  };
}

// =============================================================================
// PLUGGABLE PROVIDER ADAPTERS
// =============================================================================

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const externalSignal = options?.signal;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else if (typeof externalSignal.addEventListener === 'function') {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    if (!res.ok) return null;
    return await res.json().catch(() => null);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    if (externalSignal && typeof externalSignal.removeEventListener === 'function') {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

/**
 * Default Active Provider: AnOvA Live API Adapter
 * Combines live AniVault (/api/anivault/*, /api/emnex/*) and ReNime (/api/renime/*) endpoints with custom Firebase DB.
 */
export const aniVaultProviderAdapter = {
  id: 'anivault',
  name: 'AnOvA Live API',
  baseUrl: PRIMARY_ANIVAULT_URL,
  priority: 1,

  async fetchCatalog({ query = '', type = 'ALL', network = '', page = 1, perPage = 50 } = {}) {
    const targetNet = network ? resolveNetworkId(network) : null;
    const isIndianTvNet = targetNet === 'hungama' || targetNet === 'sony-yay';
    const liveLangIndex = await getVerifiedRenimeLanguageIndex().catch(() => null);

    const pool = [];
    let upstreamHasMore = false;
    let totalCount = 0;

    const tagRenimeCategoryItems = (arr, netOverride = null, hindiFlag = true) =>
      (Array.isArray(arr) ? arr : []).map((raw) => ({
        ...raw,
        network: netOverride || raw?.network,
        networks: netOverride ? [netOverride] : raw?.networks,
        hindiAvailable: hindiFlag ? true : raw?.hindiAvailable,
        subAvailable: true,
        provider: 'renime',
        renimeProvider: 'animesalt',
      }));

    if (query && query.trim().length >= 2) {
      const [dirSearch, avSearch, emSearch] = await Promise.all([
        fetchJsonWithTimeout(`/api/anivault/directory?q=${encodeURIComponent(query.trim())}&page=${page}&perPage=${perPage}`),
        fetchJsonWithTimeout(`/api/anivault/search?q=${encodeURIComponent(query.trim())}&limit=30&page=${page}`),
        page === 1 ? fetchJsonWithTimeout(`/api/emnex/search?q=${encodeURIComponent(query.trim())}`) : Promise.resolve(null),
      ]);
      if (Array.isArray(dirSearch?.data)) {
        pool.push(...dirSearch.data);
        upstreamHasMore = Boolean(dirSearch?.pageInfo?.hasNextPage);
        totalCount = Number(dirSearch?.pageInfo?.total || 0);
      }
      if (Array.isArray(avSearch?.data)) {
        pool.push(...avSearch.data);
        if (avSearch?.pageInfo?.hasNextPage) upstreamHasMore = true;
        if (avSearch?.pageInfo?.total) totalCount = Math.max(totalCount, Number(avSearch.pageInfo.total));
      }
      if (Array.isArray(emSearch?.data)) pool.push(...emSearch.data);
    } else if (isIndianTvNet) {
      // Hungama & Sony YAY: strictly live ReNime network/kids/Hindi feeds (never random Japanese Sub-only directory pages)
      const renimeSlug = RENIME_NETWORK_SLUG_MAP[targetNet];
      const reqs = [
        renimeSlug
          ? fetchJsonWithTimeout(`/api/renime/category/network/${encodeURIComponent(renimeSlug)}?provider=animesalt&page=${page}`, {}, 6000)
          : Promise.resolve(null),
        fetchJsonWithTimeout(`/api/renime/category/language/hindi?provider=animesalt&page=${page}`, {}, 6000),
      ];
      if (page === 1) {
        reqs.push(fetchJsonWithTimeout('/api/renime/home?provider=animesalt', {}, 6000));
      }
      const [netCatJson, hindiCatJson, saltHomeJson] = await Promise.all(reqs);

      const netItems = Array.isArray(netCatJson?.data) ? netCatJson.data : [];
      pool.push(...tagRenimeCategoryItems(netItems, targetNet, true));

      const hindiItems = Array.isArray(hindiCatJson?.data) ? hindiCatJson.data : [];
      const matchingHindi = hindiItems.filter((item) => {
        const hay = String(item?.title || '').toLowerCase();
        return (NETWORK_KEYWORDS[targetNet] || []).some((kw) => hay.includes(kw));
      });
      pool.push(...tagRenimeCategoryItems(matchingHindi, targetNet, true));

      if (page === 1 && saltHomeJson?.data) {
        const cartoons = [
          ...(Array.isArray(saltHomeJson.data.cartoonSeries) ? saltHomeJson.data.cartoonSeries : []),
          ...(Array.isArray(saltHomeJson.data.cartoonFilms) ? saltHomeJson.data.cartoonFilms : []),
        ];
        if (targetNet === 'hungama') {
          pool.push(...tagRenimeCategoryItems(cartoons, 'hungama', true));
        } else {
          const matchingCartoons = cartoons.filter((c) => {
            const hay = String(c?.title || '').toLowerCase();
            return (NETWORK_KEYWORDS['sony-yay'] || []).some((kw) => hay.includes(kw));
          });
          pool.push(...tagRenimeCategoryItems(matchingCartoons, 'sony-yay', true));
        }
      }

      upstreamHasMore = Boolean(netCatJson?.hasNextPage) || Boolean(hindiCatJson?.hasNextPage && page < 15);
    } else if (targetNet) {
      // Standard networks (Crunchyroll, Netflix, Prime Video, Disney+ Hotstar, Disney Channel, Cartoon Network):
      // combine live ReNime category page + paginated AniVault directory pages with loop-until-filled pagination
      const renimeSlug = RENIME_NETWORK_SLUG_MAP[targetNet];
      const renimePromise = renimeSlug
        ? fetchJsonWithTimeout(`/api/renime/category/network/${encodeURIComponent(renimeSlug)}?provider=animesalt&page=${page}`, {}, 6000)
        : Promise.resolve(null);

      if (page === 1) {
        const [renimeNetJson, avCat, homeJson, movieGenreJson, dirPage1] = await Promise.all([
          renimePromise,
          fetchJsonWithTimeout('/api/anivault/catalogue'),
          fetchJsonWithTimeout('/api/emnex/home'),
          fetchJsonWithTimeout('/api/emnex/genre/Movie?page=1'),
          fetchJsonWithTimeout(`/api/anivault/directory?page=1&perPage=${perPage}&sort=popular`),
        ]);

        if (Array.isArray(renimeNetJson?.data)) {
          pool.push(...tagRenimeCategoryItems(renimeNetJson.data, targetNet, true));
        }
        if (Array.isArray(avCat?.data?.bulk)) pool.push(...avCat.data.bulk);
        if (Array.isArray(avCat?.data?.seasonal)) pool.push(...avCat.data.seasonal);
        if (Array.isArray(avCat?.data?.trending)) pool.push(...avCat.data.trending);
        if (homeJson?.data) {
          const d = homeJson.data;
          pool.push(
            ...(d.trending || []),
            ...(d.mostPopular || []),
            ...(d.newAdded || []),
            ...(d.completedAnimes || []),
            ...(d.mostFavoriteAnimes || []),
            ...(d.movies || [])
          );
        }
        if (Array.isArray(movieGenreJson?.data)) pool.push(...movieGenreJson.data);
        if (Array.isArray(dirPage1?.data)) pool.push(...dirPage1.data);

        upstreamHasMore = Boolean(
          renimeNetJson?.hasNextPage ||
          dirPage1?.pageInfo?.hasNextPage ||
          avCat?.data?.bulk?.length > 0
        );
      } else {
        const renimeNetJson = await renimePromise;
        if (Array.isArray(renimeNetJson?.data)) {
          pool.push(...tagRenimeCategoryItems(renimeNetJson.data, targetNet, true));
        }

        const dirStartPage = (page - 1) * 3 + 1;
        let dirHasNext = false;
        let matchedCount = pool.length;

        // Advance up to 4 upstream directory pages until enough shows match the active network
        for (let offset = 0; offset < 4; offset += 1) {
          const dirParams = new URLSearchParams({
            page: String(dirStartPage + offset),
            perPage: String(perPage),
            sort: 'popular',
          });
          if (type === 'MOVIES' || type === 'movie') {
            dirParams.set('type', 'MOVIE');
          }
          const dirPage = await fetchJsonWithTimeout(`/api/anivault/directory?${dirParams.toString()}`);
          const rows = Array.isArray(dirPage?.data) ? dirPage.data : [];
          if (rows.length === 0) {
            dirHasNext = false;
            break;
          }
          pool.push(...rows);
          for (const row of rows) {
            const net = detectNetwork(row);
            const nets = detectAffiliatedNetworks(row, net);
            if (net === targetNet || nets.includes(targetNet)) {
              matchedCount += 1;
            }
          }
          dirHasNext = Boolean(dirPage?.pageInfo?.hasNextPage);
          if (!dirHasNext || matchedCount >= 12) break;
        }

        upstreamHasMore = Boolean(renimeNetJson?.hasNextPage || dirHasNext);
      }
    } else if (page > 1) {
      const dirParams = new URLSearchParams({
        page: String(page + 1),
        perPage: String(perPage),
        sort: 'popular',
      });
      if (type === 'MOVIES' || type === 'movie') {
        dirParams.set('type', 'MOVIE');
      }
      const dirPage = await fetchJsonWithTimeout(`/api/anivault/directory?${dirParams.toString()}`);
      if (Array.isArray(dirPage?.data)) {
        pool.push(...dirPage.data);
        upstreamHasMore = Boolean(dirPage?.pageInfo?.hasNextPage);
        totalCount = Number(dirPage?.pageInfo?.total || 0);
      }
    } else {
      const [avCat, homeJson, movieGenreJson] = await Promise.all([
        fetchJsonWithTimeout('/api/anivault/catalogue'),
        fetchJsonWithTimeout('/api/emnex/home'),
        fetchJsonWithTimeout('/api/emnex/genre/Movie?page=1'),
      ]);

      if (Array.isArray(avCat?.data?.bulk)) {
        pool.push(...avCat.data.bulk);
        upstreamHasMore = true;
      }
      if (Array.isArray(avCat?.data?.seasonal)) pool.push(...avCat.data.seasonal);
      if (Array.isArray(avCat?.data?.trending)) pool.push(...avCat.data.trending);
      if (homeJson?.data) {
        const d = homeJson.data;
        pool.push(
          ...(d.trending || []),
          ...(d.mostPopular || []),
          ...(d.newAdded || []),
          ...(d.completedAnimes || []),
          ...(d.mostFavoriteAnimes || []),
          ...(d.movies || [])
        );
      }
      if (Array.isArray(movieGenreJson?.data)) {
        pool.push(...movieGenreJson.data);
      }
    }

    // 2. Custom Firebase DB shows (page 1 only, zero static catalog fallback injection)
    if (page === 1) {
      try {
        const customMap = await getCustomAnimes().catch(() => ({}));
        if (customMap && typeof customMap === 'object') {
          for (const item of Object.values(customMap)) {
            if (item && item.visibility !== 'draft') {
              pool.push(item);
            }
          }
        }
      } catch (_) {}
    }

    // Normalize every record into the unified schema and merge duplicates additively
    const normalizedMap = new Map();
    const seenTitleKeys = new Map();
    for (const raw of pool) {
      const norm = normalizeShow(raw, this.id, this.name, liveLangIndex);
      if (!norm) continue;
      const idKey = norm.id.toLowerCase();
      const formatTag = String(norm.type || norm.format || '').toLowerCase() === 'movie' ? '_movie' : '_series';
      const yearTag = norm.year ? `_${norm.year}` : '';
      const cleanTitle = norm.title.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
      const titleKey = cleanTitle.length >= 2 ? `${cleanTitle}${formatTag}${yearTag}` : '';

      const existingIdKey = normalizedMap.has(idKey) ? idKey : (titleKey ? seenTitleKeys.get(titleKey) : null);
      if (existingIdKey && normalizedMap.has(existingIdKey)) {
        const prev = normalizedMap.get(existingIdKey);
        const mergedHindi = Boolean(prev.hindiAvailable || norm.hindiAvailable);
        const mergedDub = prev.dubAvailable === true || norm.dubAvailable === true ? true : (prev.dubAvailable ?? norm.dubAvailable);
        normalizedMap.set(existingIdKey, {
          ...norm,
          ...prev,
          anilistId: prev.anilistId || norm.anilistId,
          malId: prev.malId || norm.malId,
          poster: prev.poster || norm.poster,
          banner: prev.banner || norm.banner,
          hindiAvailable: mergedHindi,
          dubAvailable: mergedDub,
          language: buildLanguageLabel({
            ...prev,
            hindiAvailable: mergedHindi,
            dubAvailable: mergedDub,
          }),
          provider: prev.provider || norm.provider,
          renimeProvider: prev.renimeProvider || norm.renimeProvider,
        });
        continue;
      }

      normalizedMap.set(idKey, norm);
      if (titleKey) seenTitleKeys.set(titleKey, idKey);
    }

    let items = Array.from(normalizedMap.values());

    if (targetNet) {
      items = items.filter((item) => item.network === targetNet || (Array.isArray(item.networks) && item.networks.includes(targetNet)));
    }

    if (type && type !== 'ALL') {
      const targetType = type === 'MOVIES' || type === 'movie' ? 'movie' : 'series';
      items = items.filter((item) => item.type === targetType);
    }

    if (query && query.trim()) {
      const qTokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
      items = items.filter((item) => {
        const hay = [
          item.title,
          item.romajiTitle,
          item.japaneseTitle,
          ...(Array.isArray(item.genres) ? item.genres : []),
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        const matchesAll = qTokens.every((tok) => hay.includes(tok));
        if (matchesAll) return true;
        const isLiveApiHit = item.source === 'anivault' || item.source === 'anivexa' || item.source === 'renime';
        return isLiveApiHit && qTokens.some((tok) => hay.includes(tok));
      });
    }

    const result = items;
    result.hasMore = Boolean(upstreamHasMore) || (Boolean(query) && totalCount > page * perPage);
    result.totalCount = totalCount || result.length;
    return result;
  },

  async fetchAnimeById(id, titleHint = '', hints = {}) {
    const cleanId = String(id || '').trim();
    if (!cleanId) return null;

    const qs = buildAnimeIdentityQueryParams({
      id: cleanId,
      anilistId: hints?.anilistId,
      malId: hints?.malId,
      title: titleHint || hints?.title || '',
      type: hints?.type || hints?.format,
    }).toString();
    const titleParam = qs ? `?${qs}` : '';
    const [detailRes, epRes] = await Promise.all([
      fetchJsonWithTimeout(`/api/anivault/anime/${encodeURIComponent(cleanId)}${titleParam}`),
      fetchJsonWithTimeout(`/api/anivault/anime/${encodeURIComponent(cleanId)}/episodes${titleParam}`),
    ]);

    const rawDetail =
      detailRes?.data ||
      (titleHint ? { id: cleanId, title: titleHint } : null);

    if (!rawDetail) return null;

    const merged = {
      ...rawDetail,
      id: cleanId,
      episodes: Array.isArray(epRes?.data) && epRes.data.length > 0 ? epRes.data : rawDetail.episodes,
    };
    return normalizeShow(merged, this.id, this.name);
  },

  async fetchEpisodeServers(showOrId, epNumber = 1, preferredLang = 'dub', fetchOpts = {}) {
    const id = typeof showOrId === 'string' ? showOrId : showOrId?.id;
    const rawTitle = typeof showOrId === 'object' ? showOrId?.title : '';
    const title = rawTitle && !isPlaceholderServerLabel(rawTitle) ? rawTitle.trim() : '';
    const anilistId = typeof showOrId === 'object' ? (showOrId?.anilistId || showOrId?.al_id) : undefined;
    const malId = typeof showOrId === 'object' ? (showOrId?.malId || showOrId?.mal_id) : undefined;
    const ep = Math.max(1, Number(epNumber) || 1);

    const params = new URLSearchParams();
    if (id) params.set('id', String(id));
    if (anilistId) params.set('anilistId', String(anilistId));
    if (malId) params.set('malId', String(malId));
    if (title) params.set('title', title);
    params.set('ep', String(ep));
    params.set('type', preferredLang === 'sub' ? 'sub' : 'dub');

    const catRes = await fetchJsonWithTimeout(`/api/anivault/categorized-servers?${params.toString()}`, fetchOpts?.signal ? { signal: fetchOpts.signal } : {}, 22000);
    if (!catRes?.success) return null;
    if (!matchesRequestedAnimeAndEp({ anilistId, malId, title, ep, payload: catRes })) return null;

    const extracted = extractNormalizedServers(catRes, { type: preferredLang === 'sub' ? 'sub' : 'dub' });
    const mergeServerLists = (primary = [], secondary = []) => {
      const merged = [];
      const seen = new Set();
      for (const srv of [...(Array.isArray(primary) ? primary : []), ...(Array.isArray(secondary) ? secondary : [])]) {
        if (!srv) continue;
        const cleanName = sanitizeServerLabel(srv, '');
        if (!cleanName || isPlaceholderServerLabel(cleanName)) continue;
        const checkUrl = String(srv.embedUrl || srv.streamUrl || srv.url || '').trim();
        if (isBrokenUpstreamServerOrUrl(checkUrl, cleanName, srv.provider || '')) continue;
        const sanitizedSrv = cleanName !== srv.name ? { ...srv, name: cleanName } : srv;
        const normLang = String(sanitizedSrv.lang || sanitizedSrv.audioLanguage || sanitizedSrv.audioLang || '').trim().toLowerCase();
        const normTrack =
          sanitizedSrv.audioTrack !== undefined && sanitizedSrv.audioTrack !== null
            ? String(sanitizedSrv.audioTrack).trim().toLowerCase()
            : '';
        const key = `${String(sanitizedSrv.provider || '').trim().toLowerCase()}::${cleanName.toLowerCase()}::${String(sanitizedSrv.playbackType || '').toLowerCase()}::${normLang}::${normTrack}::${checkUrl.toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(sanitizedSrv);
      }
      return merged;
    };

    const metaIgnoreKeys = new Set([
      'all',
      'downloads',
      'hasSub',
      'hasEnglishDub',
      'hasHindiDub',
      'hasKoreanDub',
      'hasTamilDub',
      'hasTeluguDub',
      'hasBengaliDub',
      'hasMalayalamDub',
      'hasKannadaDub',
      'hasMultiAudio',
      'hasUnknownAudio',
      'hasRaw',
      'rawCount',
      'hasEmbed',
      'availableDubs',
      'dubGroups',
      'dubLanguageGroups',
    ]);
    const rawCats = catRes.categories || {};
    const allCatKeys = Array.from(
      new Set([
        ...Object.keys(rawCats),
        ...Object.keys(extracted).filter((k) => !metaIgnoreKeys.has(k)),
      ])
    ).filter((k) => k !== 'hls');

    const mergedCategories = {
      sub: [],
      englishDub: [],
      hindiDub: [],
      koreanDub: [],
      embed: [],
    };
    for (const catKey of allCatKeys) {
      mergedCategories[catKey] = mergeServerLists(rawCats[catKey], extracted[catKey]);
    }
    mergedCategories.hls = mergeServerLists(rawCats.hls, extracted.hls).filter(
      (s) => s.playbackType !== 'iframe' && s.playbackType !== 'mp4'
    );
    const mergedDownloads = Array.isArray(catRes.episodeDownloads) && catRes.episodeDownloads.length > 0
      ? catRes.episodeDownloads
      : extracted.downloads;

    const dubGroups = buildClientDubGroups(mergedCategories);
    const availableDubs = dubGroups.map((g) => g.category);

    return {
      ...catRes,
      categories: mergedCategories,
      episodeDownloads: mergedDownloads,
      hasSub: (mergedCategories.sub || []).length > 0,
      hasEnglishDub: (mergedCategories.englishDub || []).length > 0,
      hasDub: dubGroups.some((g) => g.type === 'dub' && g.count > 0),
      hasHindiDub: Boolean(catRes.hasHindiDub || extracted.hasHindiDub || (mergedCategories.hindiDub || []).length > 0),
      hasKoreanDub: Boolean(catRes.hasKoreanDub || extracted.hasKoreanDub || (mergedCategories.koreanDub || []).length > 0),
      hasTamilDub: Boolean((mergedCategories.tamilDub || []).length > 0),
      hasTeluguDub: Boolean((mergedCategories.teluguDub || []).length > 0),
      hasMalayalamDub: Boolean((mergedCategories.malayalamDub || []).length > 0),
      hasKannadaDub: Boolean((mergedCategories.kannadaDub || []).length > 0),
      hasBengaliDub: Boolean((mergedCategories.bengaliDub || []).length > 0),
      hasMultiAudio: Boolean(catRes.hasMultiAudio || (mergedCategories.multiAudio || []).length > 0),
      hasUnknownAudio: Boolean((mergedCategories.unknownAudio || []).length > 0),
      hasRaw: Boolean((mergedCategories.raw || []).length > 0),
      rawCount: (mergedCategories.raw || []).length,
      hasEmbed: Boolean(catRes.hasEmbed || extracted.hasEmbed || (mergedCategories.embed || []).length > 0),
      availableDubs,
      dubGroups,
    };
  },

  async resolveEpisodeStream(showOrId, epNumber = 1, preferredLang = 'dub') {
    const id = typeof showOrId === 'string' ? showOrId : showOrId?.id;
    const title = typeof showOrId === 'object' ? showOrId?.title : '';
    const anilistId = typeof showOrId === 'object' ? (showOrId?.anilistId || showOrId?.al_id) : undefined;
    const malId = typeof showOrId === 'object' ? (showOrId?.malId || showOrId?.mal_id) : undefined;
    const ep = Math.max(1, Number(epNumber) || 1);

    // 1. If show already carries explicit episode servers or streamUrl, extract ALL servers & downloads first
    if (typeof showOrId === 'object' && Array.isArray(showOrId?.episodes)) {
      const epMatch = showOrId.episodes.find((e) => Number(e.number) === ep);
      if (epMatch?.streamUrl) {
        const extracted = extractNormalizedServers(epMatch, { type: preferredLang === 'sub' ? 'sub' : 'dub' });
        return {
          streamUrl: epMatch.streamUrl,
          embedUrl: epMatch.embedUrl || null,
          downloadUrl: epMatch.downloadUrl || extracted.downloads[0]?.url || null,
          downloads: extracted.downloads,
          playbackMode: epMatch.playbackType || 'hls',
          server: epMatch.server || showOrId.providerName || 'External API',
          language: epMatch.language || showOrId.language || 'Dub',
          subtitles: epMatch.subtitles || [],
          categories: {
            sub: extracted.sub,
            englishDub: extracted.englishDub,
            hindiDub: extracted.hindiDub,
            koreanDub: extracted.koreanDub,
            embed: extracted.embed,
            hls: extracted.hls,
          },
        };
      }
    }

    // 2. Otherwise query live AniVault categorized servers & resolve stream strictly within the requested language
    const catRes = await this.fetchEpisodeServers(showOrId, ep, preferredLang);
    if (!catRes?.categories) return null;

    const cats = catRes.categories;
    const prefLower = String(preferredLang || '').trim().toLowerCase();
    const prefSpec = getClientLanguageSpec(!prefLower || prefLower === 'dub' ? 'english' : prefLower);
    const matchingEmbeds = (cats.embed || []).filter((s) =>
      prefSpec.type === 'sub' ? s.type === 'sub' || s.lang === 'japanese' : s.lang === prefSpec.lang
    );
    const candidates = [
      ...(Array.isArray(cats[prefSpec.category]) ? cats[prefSpec.category] : []),
      ...matchingEmbeds,
    ];

    for (const srv of candidates) {
      const res = await fetchJsonWithTimeout(
        '/api/anivault/resolve-server',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id,
            anilistId,
            malId,
            serverId: srv.id,
            provider: srv.provider,
            category: srv.category,
            lang: srv.lang,
            title,
            ep,
            type: srv.type === 'sub' ? 'sub' : 'dub',
            embedUrl: srv.embedUrl,
            downloadUrl: srv.downloadUrl,
          }),
        },
        16000
      );
      if (res?.success && res?.data?.streamUrl) {
        if (!matchesRequestedAnimeAndEp({ anilistId, malId, title, ep, payload: res.data })) continue;
        const resolvedName = sanitizeServerLabel(
          { name: res.data.serverName || res.data.server, provider: srv.provider },
          srv.name
        );
        if (!resolvedName || isBrokenUpstreamServerOrUrl(res.data.streamUrl, resolvedName, srv.provider)) continue;
        return {
          streamUrl: res.data.streamUrl,
          embedUrl: res.data.embedUrl || srv.embedUrl || null,
          downloadUrl: res.data.downloadUrl || srv.downloadUrl || catRes.episodeDownloads?.[0]?.url || null,
          downloads: res.data.downloads || srv.downloads || catRes.episodeDownloads || [],
          playbackMode: res.data.playbackMode || srv.playbackType || 'hls',
          server: resolvedName,
          language: res.data.detectedLanguage || srv.lang,
          subtitles: res.data.subtitles || [],
          categories: cats,
          episodeDownloads: catRes.episodeDownloads || [],
        };
      }
    }

    return null;
  },
};

/**
 * Backup Provider 2: Anivexa via Server-Side API Proxy (`/api/anivault/*`)
 * Routes all Anivexa lookups through existing Express server endpoints so
 * there are no direct browser CORS fetches to https://api2.anova.cc.cd.
 */
function isAnivexaBackupEntry(srv) {
  const prov = String(srv?.provider || '').trim().toLowerCase();
  const id = String(srv?.id || '').trim().toLowerCase();
  return prov.startsWith('anivexa:') || prov === 'anivexa' || id.startsWith('anivexa-');
}

export const anivexaBackupAdapter = {
  id: 'anivexa-backup',
  name: 'Anivexa Backup API',
  baseUrl: '/api/anivault',
  priority: 30,

  async fetchCatalog() {
    // Anivexa (API 2) is an episode/stream provider keyed by AniList ID; it has no /search or /trending endpoints.
    return [];
  },

  async fetchAnimeById(id, titleHint = '', hints = {}) {
    const cleanId = String(id || '').trim();
    if (!cleanId) return null;
    const qs = buildAnimeIdentityQueryParams({
      id: cleanId,
      anilistId: hints?.anilistId ?? (/^\d+$/.test(cleanId) ? Number(cleanId) : undefined),
      malId: hints?.malId,
      title: titleHint || hints?.title || '',
      type: hints?.type || hints?.format,
    }).toString();
    const detailRes = await fetchJsonWithTimeout(
      `/api/anivault/anime/${encodeURIComponent(cleanId)}${qs ? `?${qs}` : ''}`,
      {},
      6500
    );
    const data = detailRes?.data;
    if (data && (data.title || data.romajiTitle || data.englishTitle)) {
      return normalizeShow({ ...data, id: cleanId }, this.id, this.name);
    }
    return null;
  },

  async fetchEpisodeServers(showOrId, epNumber = 1, preferredLang = 'dub', fetchOpts = {}) {
    const id = typeof showOrId === 'object' ? showOrId?.id : String(showOrId || '').trim();
    const anilistId =
      typeof showOrId === 'object'
        ? (showOrId?.anilistId || showOrId?.al_id)
        : (/^\d+$/.test(String(showOrId)) ? Number(showOrId) : undefined);
    const malId = typeof showOrId === 'object' ? (showOrId?.malId || showOrId?.mal_id) : undefined;
    const reqFormat = typeof showOrId === 'object' ? (showOrId?.format || showOrId?.type) : undefined;
    const rawTitle = typeof showOrId === 'object' ? showOrId?.title : '';
    const title = rawTitle && !isPlaceholderServerLabel(rawTitle) ? rawTitle.trim() : '';
    const callerAliases = typeof showOrId === 'object'
      ? [
          title,
          showOrId?.englishTitle,
          showOrId?.romajiTitle,
          showOrId?.japaneseTitle,
          ...(Array.isArray(showOrId?.alternateTitles) ? showOrId.alternateTitles : []),
          ...(Array.isArray(showOrId?.synonyms) ? showOrId.synonyms : []),
        ].filter((t) => typeof t === 'string' && t.trim() && !isPlaceholderServerLabel(t))
      : (title ? [title] : []);
    const ep = Math.max(1, Number(epNumber) || 1);
    if (!id && !anilistId) return null;

    const params = new URLSearchParams();
    if (id) params.set('id', String(id));
    if (anilistId) params.set('anilistId', String(anilistId));
    if (malId) params.set('malId', String(malId));
    if (title) params.set('title', title);
    if (reqFormat) params.set('format', String(reqFormat));
    if (callerAliases.length > 0) params.set('aliases', callerAliases.join('||'));
    params.set('ep', String(ep));
    params.set('type', preferredLang === 'sub' ? 'sub' : 'dub');

    const catRes = await fetchJsonWithTimeout(`/api/anivault/categorized-servers?${params.toString()}`, fetchOpts?.signal ? { signal: fetchOpts.signal } : {}, 22000);
    if (!catRes?.success) return null;
    if (!matchesRequestedAnimeAndEp({ anilistId, malId, title, aliases: callerAliases, format: reqFormat, ep, payload: catRes })) {
      return null;
    }

    const extracted = extractNormalizedServers(catRes, { type: preferredLang === 'sub' ? 'sub' : 'dub' });
    const rawCats = catRes.categories || {};
    const metaIgnoreKeys = new Set([
      'all',
      'downloads',
      'hasSub',
      'hasEnglishDub',
      'hasHindiDub',
      'hasKoreanDub',
      'hasTamilDub',
      'hasTeluguDub',
      'hasBengaliDub',
      'hasMalayalamDub',
      'hasKannadaDub',
      'hasMultiAudio',
      'hasUnknownAudio',
      'hasRaw',
      'rawCount',
      'hasEmbed',
      'availableDubs',
      'dubGroups',
      'dubLanguageGroups',
    ]);
    const catKeys = Array.from(
      new Set([
        'sub',
        'englishDub',
        'hindiDub',
        'koreanDub',
        'embed',
        ...Object.keys(rawCats),
        ...Object.keys(extracted).filter((k) => !metaIgnoreKeys.has(k)),
      ])
    ).filter((k) => k !== 'hls');

    const categories = {
      sub: [],
      englishDub: [],
      hindiDub: [],
      koreanDub: [],
      embed: [],
    };
    let anivexaCount = 0;

    for (const catKey of catKeys) {
      const seen = new Set();
      const filtered = [];
      for (const srv of [
        ...(Array.isArray(rawCats[catKey]) ? rawCats[catKey] : []),
        ...(Array.isArray(extracted[catKey]) ? extracted[catKey] : []),
      ]) {
        if (!srv || !isAnivexaBackupEntry(srv)) continue;
        const cleanName = sanitizeServerLabel(srv, '');
        if (!cleanName || isPlaceholderServerLabel(cleanName)) continue;
        const checkUrl = String(srv.embedUrl || srv.streamUrl || srv.url || '').trim();
        if (isBrokenUpstreamServerOrUrl(checkUrl, cleanName, srv.provider || '')) continue;
        const sanitized = cleanName !== srv.name ? { ...srv, name: cleanName } : srv;
        const normLang = String(sanitized.lang || sanitized.audioLanguage || sanitized.audioLang || '').trim().toLowerCase();
        const normTrack =
          sanitized.audioTrack !== undefined && sanitized.audioTrack !== null
            ? String(sanitized.audioTrack).trim().toLowerCase()
            : '';
        const key = `${String(sanitized.provider || '').toLowerCase()}::${cleanName.toLowerCase()}::${String(sanitized.playbackType || '').toLowerCase()}::${normLang}::${normTrack}::${checkUrl.toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        filtered.push(sanitized);
        anivexaCount++;
      }
      categories[catKey] = filtered;
    }

    if (anivexaCount === 0) {
      return null;
    }

    const hlsList = Object.entries(categories)
      .filter(([k]) => k !== 'embed' && k !== 'hls' && k !== 'raw')
      .flatMap(([, list]) => list.filter((s) => s.playbackType !== 'iframe' && s.playbackType !== 'mp4'));

    const dubGroups = buildClientDubGroups(categories);

    return {
      success: true,
      episode: ep,
      anilistId: anilistId || catRes.anilistId,
      partial: Boolean(catRes.partial),
      ...(Array.isArray(catRes.incompleteProviders) ? { incompleteProviders: catRes.incompleteProviders } : {}),
      categories: { ...categories, hls: hlsList },
      episodeDownloads: Array.isArray(catRes.episodeDownloads) ? catRes.episodeDownloads : extracted.downloads || [],
      hasSub: (categories.sub || []).length > 0,
      hasEnglishDub: (categories.englishDub || []).length > 0,
      hasDub: dubGroups.some((g) => g.type === 'dub' && g.count > 0),
      hasHindiDub: (categories.hindiDub || []).length > 0,
      hasKoreanDub: (categories.koreanDub || []).length > 0,
      hasTamilDub: (categories.tamilDub || []).length > 0,
      hasTeluguDub: (categories.teluguDub || []).length > 0,
      hasMalayalamDub: (categories.malayalamDub || []).length > 0,
      hasKannadaDub: (categories.kannadaDub || []).length > 0,
      hasBengaliDub: (categories.bengaliDub || []).length > 0,
      hasMultiAudio: (categories.multiAudio || []).length > 0,
      hasUnknownAudio: (categories.unknownAudio || []).length > 0,
      hasRaw: (categories.raw || []).length > 0,
      rawCount: (categories.raw || []).length,
      hasEmbed: (categories.embed || []).length > 0,
      availableDubs: dubGroups.map((g) => g.category),
      dubGroups,
    };
  },

  async resolveEpisodeStream(showOrId, epNumber = 1, preferredLang = 'dub') {
    const id = typeof showOrId === 'object' ? showOrId?.id : String(showOrId || '').trim();
    const anilistId =
      typeof showOrId === 'object'
        ? (showOrId?.anilistId || showOrId?.al_id)
        : (/^\d+$/.test(String(showOrId)) ? Number(showOrId) : undefined);
    const malId = typeof showOrId === 'object' ? (showOrId?.malId || showOrId?.mal_id) : undefined;
    const reqFormat = typeof showOrId === 'object' ? (showOrId?.format || showOrId?.type) : undefined;
    const title = typeof showOrId === 'object' ? showOrId?.title : '';
    const callerAliases = typeof showOrId === 'object'
      ? [
          title,
          showOrId?.englishTitle,
          showOrId?.romajiTitle,
          showOrId?.japaneseTitle,
          ...(Array.isArray(showOrId?.alternateTitles) ? showOrId.alternateTitles : []),
        ].filter(Boolean)
      : (title ? [title] : []);
    const ep = Math.max(1, Number(epNumber) || 1);
    if (!id && !anilistId) return null;

    const reqSpec = getClientLanguageSpec(preferredLang === 'dub' ? 'english' : preferredLang);
    const disc = await this.fetchEpisodeServers(showOrId, ep, preferredLang);
    if (!disc?.categories) return null;

    const candidates = Array.isArray(disc.categories[reqSpec.category])
      ? disc.categories[reqSpec.category]
      : [];

    for (const srv of candidates || []) {
      if (srv.streamUrl && srv.playbackType !== 'iframe') {
        return {
          streamUrl: srv.streamUrl,
          embedUrl: srv.embedUrl || null,
          downloadUrl: srv.downloadUrl || null,
          downloads: srv.downloads || [],
          playbackMode: srv.playbackType || 'hls',
          server: srv.name,
          language: srv.lang,
          subtitles: [],
        };
      }
      const res = await fetchJsonWithTimeout(
        '/api/anivault/resolve-server',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: id || undefined,
            anilistId,
            malId,
            serverId: srv.id,
            serverName: srv.name,
            provider: srv.provider,
            category: srv.category,
            lang: srv.lang,
            title,
            aliases: callerAliases,
            format: reqFormat,
            ep,
            type: srv.type,
            embedUrl: srv.embedUrl || undefined,
            streamUrl: srv.streamUrl || undefined,
            downloadUrl: srv.downloadUrl || undefined,
          }),
        },
        8500
      );
      if (
        res?.success &&
        res?.data?.streamUrl &&
        matchesRequestedAnimeAndEp({ anilistId, malId, title, aliases: callerAliases, format: reqFormat, ep, payload: res.data })
      ) {
        const cleanName = sanitizeServerLabel({ name: res.data.serverName, provider: srv.provider }, srv.name);
        if (!cleanName || isBrokenUpstreamServerOrUrl(res.data.streamUrl, cleanName, srv.provider)) continue;
        return {
          streamUrl: res.data.streamUrl,
          embedUrl: res.data.embedUrl || null,
          downloadUrl: res.data.downloadUrl || null,
          downloads: res.data.downloads || [],
          playbackMode: res.data.playbackMode || 'hls',
          server: cleanName,
          language: res.data.detectedLanguage || srv.lang,
          subtitles: filterValidSubtitlesClient(res.data.subtitles),
        };
      }
    }
    return null;
  },
};

/**
 * Factory helper to wrap ANY future REST JSON API into a compatible provider adapter.
 * Expected JSON shapes supported automatically: array, { data: [...] }, { items: [...] }, { results: [...] }, { animes: [...] }.
 */
export function createRestJsonProviderAdapter({
  id,
  name,
  baseUrl,
  catalogPath = '/anime',
  searchPath = '/search?q={query}',
  detailPath = '/anime/{id}',
  headers = {},
  priority = 10,
}) {
  const cleanBase = String(baseUrl || '').replace(/\/+$/, '');
  return {
    id,
    name,
    baseUrl: cleanBase,
    priority,

    async fetchCatalog({ query = '', type = 'ALL', network = '' } = {}) {
      const endpoint = query
        ? `${cleanBase}${searchPath.replace('{query}', encodeURIComponent(query))}`
        : `${cleanBase}${catalogPath}`;
      const json = await fetchJsonWithTimeout(endpoint, { headers }, 7000);
      if (!json) return [];
      const rawList = Array.isArray(json)
        ? json
        : Array.isArray(json.data)
        ? json.data
        : Array.isArray(json.items)
        ? json.items
        : Array.isArray(json.results)
        ? json.results
        : Array.isArray(json.animes)
        ? json.animes
        : [];

      let normalized = rawList.map((item) => normalizeShow(item, id, name)).filter(Boolean);

      if (network) {
        const targetNet = resolveNetworkId(network);
        if (targetNet) {
          normalized = normalized.filter((s) => s.network === targetNet || s.networks?.includes(targetNet));
        }
      }
      if (type && type !== 'ALL') {
        const targetType = type === 'MOVIES' || type === 'movie' ? 'movie' : 'series';
        normalized = normalized.filter((s) => s.type === targetType);
      }
      return normalized;
    },

    async fetchAnimeById(showId) {
      const endpoint = `${cleanBase}${detailPath.replace('{id}', encodeURIComponent(String(showId)))}`;
      const json = await fetchJsonWithTimeout(endpoint, { headers }, 7000);
      const raw = json?.data || json?.anime || json;
      return normalizeShow(raw, id, name);
    },

    async resolveEpisodeStream(showOrId, epNumber = 1) {
      if (typeof showOrId === 'object' && Array.isArray(showOrId?.episodes)) {
        const epMatch = showOrId.episodes.find((e) => Number(e.number) === Number(epNumber));
        if (epMatch?.streamUrl) {
          return {
            streamUrl: epMatch.streamUrl,
            playbackMode: epMatch.playbackType || 'hls',
            server: epMatch.server || name,
            language: epMatch.language || showOrId.language || 'Dub',
            subtitles: epMatch.subtitles || [],
          };
        }
      }
      const detail = await this.fetchAnimeById(typeof showOrId === 'string' ? showOrId : showOrId?.id);
      const epMatch = detail?.episodes?.find((e) => Number(e.number) === Number(epNumber));
      if (epMatch?.streamUrl) {
        return {
          streamUrl: epMatch.streamUrl,
          playbackMode: epMatch.playbackType || 'hls',
          server: epMatch.server || name,
          language: epMatch.language || detail.language || 'Dub',
          subtitles: epMatch.subtitles || [],
        };
      }
      return null;
    },

    async fetchEpisodeServers(showOrId, epNumber = 1, _preferredLang = 'dub', fetchOpts = {}) {
      const ep = Math.max(1, Number(epNumber) || 1);
      const showObj = typeof showOrId === 'object' ? showOrId : null;
      const showId = String(showObj?.id || showOrId || '').trim();
      if (!showId) return null;

      // Try episode-level servers endpoint first, falling back to show detail episode entry
      const candidateUrls = [
        `${cleanBase}/servers?id=${encodeURIComponent(showId)}&ep=${ep}`,
        `${cleanBase}/api/categorized-servers?id=${encodeURIComponent(showId)}&ep=${ep}`,
      ];
      for (const epUrl of candidateUrls) {
        const raw = await fetchJsonWithTimeout(epUrl, fetchOpts?.signal ? { headers, signal: fetchOpts.signal } : { headers }, 6500);
        if (raw && matchesRequestedAnimeAndEp({ id: showId, title: showObj?.title, anilistId: showObj?.anilistId, malId: showObj?.malId, ep, payload: raw })) {
          const normalized = extractNormalizedServers(raw);
          if (normalized.all.length > 0 || normalized.dubGroups.length > 0) {
            const cats = {
              sub: normalized.sub || [],
              englishDub: normalized.englishDub || [],
              hindiDub: normalized.hindiDub || [],
              koreanDub: normalized.koreanDub || [],
              embed: normalized.embed || [],
            };
            for (const grp of normalized.dubGroups || []) {
              cats[grp.category] = normalized[grp.category] || [];
            }
            const dubGroups = buildClientDubGroups(cats);
            return {
              success: true,
              episode: ep,
              categories: cats,
              episodeDownloads: normalized.downloads || [],
              hasSub: cats.sub.length > 0,
              hasEnglishDub: cats.englishDub.length > 0,
              hasDub: dubGroups.some((g) => g.type === 'dub' && g.count > 0),
              hasHindiDub: cats.hindiDub.length > 0,
              hasKoreanDub: cats.koreanDub.length > 0,
              hasEmbed: cats.embed.length > 0,
              availableDubs: dubGroups.map((g) => g.category),
              dubGroups,
            };
          }
        }
      }

      const detail = await this.fetchAnimeById(showId);
      const epMatch = detail?.episodes?.find((e) => Number(e.number) === ep);
      if (epMatch?.serverCategories || (Array.isArray(epMatch?.servers) && epMatch.servers.length > 0)) {
        const extracted = extractNormalizedServers(epMatch);
        if (extracted.all.length > 0 || extracted.dubGroups.length > 0) {
          return {
            success: true,
            episode: ep,
            categories: epMatch.serverCategories || extracted,
            episodeDownloads: epMatch.downloads || extracted.downloads || [],
            hasSub: (extracted.sub || []).length > 0,
            hasEnglishDub: (extracted.englishDub || []).length > 0,
            hasDub: (extracted.dubGroups || []).some((g) => g.type === 'dub' && g.count > 0),
            hasHindiDub: (extracted.hindiDub || []).length > 0,
            hasKoreanDub: (extracted.koreanDub || []).length > 0,
            hasEmbed: (extracted.embed || []).length > 0,
            availableDubs: extracted.availableDubs || [],
            dubGroups: extracted.dubGroups || [],
          };
        }
      }
      return null;
    },
  };
}

// =============================================================================
// UNIFIED PROVIDER MANAGER & CACHE
// =============================================================================

const providersMap = new Map([
  [aniVaultProviderAdapter.id, aniVaultProviderAdapter],
  [anivexaBackupAdapter.id, anivexaBackupAdapter],
]);
let activeProviderId = aniVaultProviderAdapter.id;

const catalogCache = new Map();
const CATALOG_CACHE_TTL_MS = 120 * 1000;

export function registerAnimeProvider(adapter) {
  if (!adapter || !adapter.id || typeof adapter.fetchCatalog !== 'function') {
    throw new Error('Provider adapter must define an id and fetchCatalog() method.');
  }
  providersMap.set(adapter.id, adapter);
  catalogCache.clear();
  return adapter;
}

export function unregisterAnimeProvider(providerId) {
  if (providerId === 'anivault') return false;
  const removed = providersMap.delete(providerId);
  if (activeProviderId === providerId) {
    activeProviderId = 'anivault';
  }
  catalogCache.clear();
  return removed;
}

export function getRegisteredProviders() {
  return Array.from(providersMap.values()).sort((a, b) => Number(a.priority || 10) - Number(b.priority || 10));
}

export function setActiveProvider(providerId) {
  if (!providersMap.has(providerId)) {
    throw new Error(`Provider "${providerId}" is not registered.`);
  }
  activeProviderId = providerId;
  catalogCache.clear();
}

export function getActiveProviderId() {
  return activeProviderId;
}

export function getActiveProvider() {
  return providersMap.get(activeProviderId) || aniVaultProviderAdapter;
}

/**
 * Sync any external stream APIs registered dynamically via /api/anivault/external-apis.
 */
export async function syncExternalApiProviders() {
  const json = await fetchJsonWithTimeout('/api/anivault/external-apis', {}, 4500);
  if (json?.success && Array.isArray(json.data)) {
    for (const ext of json.data) {
      if (ext?.enabled && ext?.id && ext?.baseUrl && !providersMap.has(`ext-catalog:${ext.id}`)) {
        registerAnimeProvider(
          createRestJsonProviderAdapter({
            id: `ext-catalog:${ext.id}`,
            name: ext.name || ext.id,
            baseUrl: ext.baseUrl,
            priority: Number(ext.priority || 15),
          })
        );
      }
    }
  }
  return getRegisteredProviders();
}

/**
 * Fetch normalized catalog items from active provider (with automatic fallback across registered providers).
 */
export async function fetchCatalog({ network = '', type = 'ALL', query = '', page = 1, perPage = 50 } = {}) {
  const cacheKey = `${activeProviderId}::${network}::${type}::${query}::${page}`;
  const cached = catalogCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.payload;
  }

  const orderedProviders = [
    getActiveProvider(),
    ...getRegisteredProviders().filter((p) => p.id !== activeProviderId),
  ];

  const mergedByKey = new Map();
  let usedProvider = getActiveProvider();
  let hasMore = false;
  let totalCount = 0;

  const isTargetedQuery = Boolean((query && query.trim()) || network);
  for (const provider of orderedProviders) {
    try {
      const items = await provider.fetchCatalog({ network, type, query, page, perPage });
      if (Array.isArray(items) && items.length > 0) {
        if (mergedByKey.size === 0) usedProvider = provider;
        if (items.hasMore) hasMore = true;
        if (items.totalCount) totalCount = Math.max(totalCount, items.totalCount);
        for (const item of items) {
          const key = `${item.id.toLowerCase()}::${item.title.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')}`;
          if (!mergedByKey.has(key)) {
            mergedByKey.set(key, item);
          }
        }
        // Only stop early on generic home/browse when primary provider succeeded; for search/network queries merge ALL providers additively
        if (!isTargetedQuery && provider.id === activeProviderId && mergedByKey.size > 0) {
          break;
        }
      }
    } catch (_) {}
  }

  const finalItems = Array.from(mergedByKey.values());
  const payload = {
    items: finalItems,
    providerId: usedProvider.id,
    providerName: usedProvider.name,
    hasMore,
    page,
    total: totalCount || finalItems.length,
  };
  catalogCache.set(cacheKey, { payload, expiresAt: Date.now() + CATALOG_CACHE_TTL_MS });
  return payload;
}

/**
 * Fetch and filter shows for a dedicated Network page (`ALL`, `MOVIES`, `SERIES`).
 */
export async function fetchByNetwork(networkId, filterType = 'ALL', page = 1) {
  const canonicalNetwork = resolveNetworkId(networkId) || 'crunchyroll';
  const { items, providerId, providerName, hasMore, total } = await fetchCatalog({
    network: canonicalNetwork,
    type: filterType,
    page,
  });

  return {
    network: getNetworkById(canonicalNetwork),
    items,
    providerId,
    providerName,
    hasMore: Boolean(hasMore),
    page,
    total,
  };
}

/**
 * Fetch a single normalized anime show from the active provider (or fallback providers).
 */
export async function fetchAnimeById(id, titleHint = '') {
  const orderedProviders = [
    getActiveProvider(),
    ...getRegisteredProviders().filter((p) => p.id !== activeProviderId),
  ];
  for (const provider of orderedProviders) {
    if (typeof provider.fetchAnimeById === 'function') {
      try {
        const show = await provider.fetchAnimeById(id, titleHint);
        if (show) return show;
      } catch (_) {}
    }
  }
  return null;
}

/**
 * Universal episode stream resolution across active & fallback providers.
 */
export async function resolveEpisodeStream(showOrId, epNumber = 1, preferredLang = 'dub') {
  const providerId = typeof showOrId === 'object' ? showOrId?.providerId : activeProviderId;
  const preferredProvider = providersMap.get(providerId) || getActiveProvider();

  if (typeof preferredProvider.resolveEpisodeStream === 'function') {
    const res = await preferredProvider.resolveEpisodeStream(showOrId, epNumber, preferredLang);
    if (res?.streamUrl) return res;
  }

  for (const provider of getRegisteredProviders()) {
    if (provider.id === preferredProvider.id || typeof provider.resolveEpisodeStream !== 'function') continue;
    try {
      const res = await provider.resolveEpisodeStream(showOrId, epNumber, preferredLang);
      if (res?.streamUrl) return res;
    } catch (_) {}
  }

  return null;
}

function mergeServerCategoriesAdditively(primaryRes, backupRes) {
  if (!primaryRes) return backupRes;
  if (!backupRes) return primaryRes;

  const mergeLists = (prim = [], bkp = []) => {
    const out = [];
    const seen = new Set();
    for (const s of [...(Array.isArray(prim) ? prim : []), ...(Array.isArray(bkp) ? bkp : [])]) {
      if (!s) continue;
      const cleanName = sanitizeServerLabel(s, '');
      if (!cleanName || isPlaceholderServerLabel(cleanName)) continue;
      const urlKey = String(s.embedUrl || s.streamUrl || s.url || '').trim().toLowerCase();
      if (isBrokenUpstreamServerOrUrl(urlKey, cleanName, s.provider || '')) continue;
      const baseProv = String(s.provider || '').trim().toLowerCase().split(':')[0];
      const normLang = String(s.lang || s.audioLanguage || s.audioLang || '').trim().toLowerCase();
      const normTrack =
        s.audioTrack !== undefined && s.audioTrack !== null
          ? String(s.audioTrack).trim().toLowerCase()
          : '';
      const key = `${baseProv}::${cleanName.toLowerCase()}::${String(s.playbackType || '').toLowerCase()}::${normLang}::${normTrack}::${urlKey}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(cleanName !== s.name ? { ...s, name: cleanName } : s);
    }
    return out;
  };

  const pCats = primaryRes.categories || {};
  const bCats = backupRes.categories || {};
  const allCatKeys = Array.from(
    new Set(['sub', 'englishDub', 'hindiDub', 'koreanDub', 'embed', ...Object.keys(pCats), ...Object.keys(bCats)])
  ).filter((k) => k !== 'hls');

  const mergedCategories = {};
  for (const catKey of allCatKeys) {
    mergedCategories[catKey] = mergeLists(pCats[catKey], bCats[catKey]);
  }
  mergedCategories.hls = mergeLists(pCats.hls, bCats.hls);

  const dubGroups = buildClientDubGroups(mergedCategories);
  const availableDubs = dubGroups.map((g) => g.category);

  const mergedDownloads = [];
  const seenDlUrls = new Set();
  for (const dl of [
    ...(Array.isArray(primaryRes.episodeDownloads) ? primaryRes.episodeDownloads : []),
    ...(Array.isArray(backupRes.episodeDownloads) ? backupRes.episodeDownloads : []),
  ]) {
    if (!dl?.url) continue;
    const normUrl = String(dl.url).trim().toLowerCase();
    if (!seenDlUrls.has(normUrl)) {
      seenDlUrls.add(normUrl);
      mergedDownloads.push(dl);
    }
  }

  return {
    ...primaryRes,
    partial: Boolean(primaryRes.partial && backupRes.partial),
    categories: mergedCategories,
    episodeDownloads: mergedDownloads,
    hasSub: (mergedCategories.sub || []).length > 0,
    hasEnglishDub: (mergedCategories.englishDub || []).length > 0,
    hasDub: dubGroups.some((g) => g.type === 'dub' && g.count > 0),
    hasHindiDub: (mergedCategories.hindiDub || []).length > 0,
    hasKoreanDub: (mergedCategories.koreanDub || []).length > 0,
    hasTamilDub: (mergedCategories.tamilDub || []).length > 0,
    hasTeluguDub: (mergedCategories.teluguDub || []).length > 0,
    hasMalayalamDub: (mergedCategories.malayalamDub || []).length > 0,
    hasKannadaDub: (mergedCategories.kannadaDub || []).length > 0,
    hasBengaliDub: (mergedCategories.bengaliDub || []).length > 0,
    hasMultiAudio: (mergedCategories.multiAudio || []).length > 0,
    hasUnknownAudio: (mergedCategories.unknownAudio || []).length > 0,
    hasRaw: (mergedCategories.raw || []).length > 0,
    rawCount: (mergedCategories.raw || []).length,
    hasEmbed: (mergedCategories.embed || []).length > 0,
    availableDubs,
    dubGroups,
  };
}

export async function fetchEpisodeServers(showOrId, epNumber = 1, preferredLang = 'dub', fetchOpts = {}) {
  const orderedProviders = [
    getActiveProvider(),
    ...getRegisteredProviders().filter((p) => p.id !== activeProviderId),
  ].filter((p) => typeof p.fetchEpisodeServers === 'function');

  // Query ALL working providers/adapters in parallel & merge additively without ever stopping early
  const settled = await Promise.allSettled(
    orderedProviders.map((provider) => provider.fetchEpisodeServers(showOrId, epNumber, preferredLang, fetchOpts))
  );

  let combinedResult = null;
  for (const r of settled) {
    if (r.status === 'fulfilled' && r.value) {
      combinedResult = combinedResult ? mergeServerCategoriesAdditively(combinedResult, r.value) : r.value;
    }
  }

  return combinedResult;
}

const animeProvider = {
  NETWORKS,
  getNetworks,
  getNetworkById,
  resolveNetworkId,
  detectNetwork,
  detectHindiAvailability,
  extractNormalizedServers,
  detectLanguageAndCategory,
  getClientLanguageSpec,
  getClientDubLabel,
  buildClientDubGroups,
  sortClientDubCategories,
  mergeServerCategoriesAdditively,
  normalizeMediaType,
  normalizeEpisode,
  normalizeShow,
  registerAnimeProvider,
  unregisterAnimeProvider,
  getRegisteredProviders,
  setActiveProvider,
  getActiveProviderId,
  getActiveProvider,
  createRestJsonProviderAdapter,
  syncExternalApiProviders,
  fetchCatalog,
  fetchByNetwork,
  fetchAnimeById,
  fetchEpisodeServers,
  resolveEpisodeStream,
};

export default animeProvider;
