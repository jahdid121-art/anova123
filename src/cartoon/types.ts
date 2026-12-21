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

export interface CartoonStreamResult {
  available: boolean;
  provider: CartoonProviderId;
  contentType: CartoonContentType;
  titleId: string;
  season?: number;
  episode?: number;
  exactIdentityKey: string;
  servers: CartoonServerOption[];
  reasonCode?: string;
  message?: string;
  checkedAt: number;
}

export interface CartoonMovieDetail extends CartoonItem {
  contentType: 'movie';
  streamAvailability: CartoonStreamResult;
}

export interface CartoonCatalogResponse {
  success: boolean;
  contentType: CartoonContentType;
  providerDisabled?: boolean;
  upstreamError?: boolean;
  items: CartoonItem[];
  currentPage: number;
  totalPages: number;
  filteredOutCount: number;
  message?: string;
}

export interface CartoonPublicStatus {
  enabled: boolean;
  activeProvider: CartoonProviderId;
  workerConfigured: boolean;
  kartoonsBaseConfigured: boolean;
  kartoonsStreamsPermitted: boolean;
  bingeApiEnabled: boolean;
  allowlistCounts: {
    series: number;
    movies: number;
  };
}

export interface CartoonAdminConfigPayload {
  config: {
    enabled: boolean;
    activeProvider: CartoonProviderId;
    workerApiUrl: string;
    kartoonsBaseUrl: string;
    bingeApiEnabled: boolean;
    updatedAt: number | null;
    updatedBy: string | null;
  };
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
