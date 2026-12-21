export type CartoonContentType = 'series' | 'movie';

export type CartoonProviderId = 'expert_chainsaw' | 'kartoons' | 'bingeapi';

export interface CartoonAudioTrack {
  id: string;
  language: string;
  label: string;
  isDefault?: boolean;
  serverId: string;
}

export interface CartoonSubtitleTrack {
  id: string;
  language: string;
  label: string;
  url: string;
  format?: 'vtt' | 'srt' | 'ass' | 'unknown';
  serverId: string;
}

export interface CartoonServerOption {
  serverId: string;
  name: string;
  provider: CartoonProviderId;
  playbackType: 'iframe' | 'hls' | 'mp4';
  embedUrl?: string | null;
  streamUrl?: string | null;
  quality?: string | null;
  audioTracks: CartoonAudioTrack[];
  subtitles: CartoonSubtitleTrack[];
  exactMatchVerified: boolean;
  resolvedAt: number;
}

export interface CartoonItem {
  id: string;
  slug: string;
  title: string;
  contentType: CartoonContentType;
  poster: string | null;
  overview?: string;
  year?: string;
  rating?: string;
  studio?: string;
  network?: string;
  genres: string[];
  languages: string[];
  runtime?: string;
  totalSeasons?: number;
  sourceProvider: CartoonProviderId;
  classificationSource: 'curated_allowlist' | 'verified_western_studio';
}

export interface CartoonEpisode {
  id: string;
  seriesId: string;
  season: number;
  episode: number;
  title: string;
  image: string | null;
  exactKey: string;
}

export interface CartoonSeasonSummary {
  season: number;
  label: string;
}

export interface CartoonSeriesDetail extends CartoonItem {
  contentType: 'series';
  seasons: CartoonSeasonSummary[];
  episodes: CartoonEpisode[];
  activeSeason: number;
}

export interface CartoonMovieDetail extends CartoonItem {
  contentType: 'movie';
  streamAvailability: CartoonStreamResult;
}

export type CartoonUnavailableReason =
  | 'PROVIDER_DISABLED'
  | 'NOT_VERIFIED_CARTOON'
  | 'WRONG_CONTENT_TYPE'
  | 'EPISODE_NOT_FOUND'
  | 'EPISODE_IDENTITY_MISMATCH'
  | 'KARTOONS_TOKEN_MISSING'
  | 'KARTOONS_SHARED_AUTH_NOT_PERMITTED'
  | 'KARTOONS_UPSTREAM_UNAUTHORIZED'
  | 'UPSTREAM_UNAVAILABLE'
  | 'NO_VALIDATED_STREAMS';

export interface CartoonStreamResult {
  available: boolean;
  provider: CartoonProviderId;
  contentType: CartoonContentType;
  titleId: string;
  season?: number;
  episode?: number;
  exactIdentityKey: string;
  servers: CartoonServerOption[];
  reasonCode?: CartoonUnavailableReason;
  message?: string;
  checkedAt: number;
}

export interface CartoonClassificationInput {
  id?: string;
  slug?: string;
  title: string;
  expectedType?: CartoonContentType;
  declaredType?: string | null;
  genres?: string[];
  tags?: string[];
  studio?: string | null;
  network?: string | null;
  originCountry?: string | string[] | null;
  languages?: string[];
  overview?: string | null;
}

export type CartoonClassificationDecision =
  | 'admit_series'
  | 'admit_movie'
  | 'exclude_anime'
  | 'exclude_ambiguous'
  | 'exclude_wrong_type';

export interface CartoonClassificationResult {
  admitted: boolean;
  decision: CartoonClassificationDecision;
  contentType: CartoonContentType | null;
  classificationSource?: 'curated_allowlist' | 'verified_western_studio';
  canonicalSlug?: string;
  matchedStudio?: string;
  matchedNetwork?: string;
  reason: string;
}

export interface CartoonProviderConfig {
  enabled: boolean;
  activeProvider: CartoonProviderId;
  workerApiUrl: string;
  kartoonsBaseUrl: string;
  bingeApiEnabled: boolean;
  updatedAt: number | null;
  updatedBy: string | null;
}

export interface CartoonAdminStatusPayload {
  config: CartoonProviderConfig;
  kartoonsPolicy: {
    tokenConfigured: boolean;
    sharedServerTokenAuthorized: boolean;
    streamsPermitted: boolean;
    policyNote: string;
  };
  classifierStats: {
    totalEvaluated: number;
    admittedSeries: number;
    admittedMovies: number;
    excludedAnime: number;
    excludedAmbiguous: number;
    excludedWrongType: number;
  };
  allowlistCounts: {
    series: number;
    movies: number;
  };
}
