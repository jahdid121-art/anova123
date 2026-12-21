/**
 * Pure server-selection, failover gating, and direct-embed validation helpers
 * used by Watch.tsx so user manual selections and stream identity checks are
 * deterministic and unit-testable.
 */

export interface FailoverGateInput {
  autoServerSwitch: boolean;
  isManualSelection: boolean;
}

export type PlaybackErrorAction =
  | { action: 'failover'; reason: string }
  | { action: 'show_error'; reason: string; code: string };

/**
 * Automatic server failover is permitted ONLY when automatic server-selection
 * mode is active and the user has NOT manually selected a server.
 */
export function shouldTriggerAutoFailover(input: FailoverGateInput): boolean {
  return Boolean(input.autoServerSwitch && !input.isManualSelection);
}

/**
 * Resolves what the player should do on media/HLS/iframe/postMessage errors.
 * When manual server selection is active, keeps the selected server and surfaces
 * a clear error instead of silently switching away.
 */
export function resolvePlaybackErrorAction(input: {
  autoServerSwitch: boolean;
  isManualSelection: boolean;
  reason: string;
  code: string;
}): PlaybackErrorAction {
  if (shouldTriggerAutoFailover(input)) {
    return { action: 'failover', reason: input.reason };
  }
  const cleanReason = String(input.reason || 'Stream playback failed').trim();
  return {
    action: 'show_error',
    reason: input.isManualSelection
      ? `Selected server failed to play (${cleanReason}). Choose another server manually to switch.`
      : cleanReason,
    code: input.code,
  };
}

/**
 * Computes next manual-selection state when switching AniVault/Anivexa/ReNime servers.
 * Automatic failover calls pass `{ isAutoFallback: true }` and MUST NOT mark
 * themselves as manual selections.
 */
export function nextManualSelectionState(
  currentManualSelection: boolean,
  switchOpts?: { isAutoFallback?: boolean }
): boolean {
  if (switchOpts?.isAutoFallback) {
    return currentManualSelection;
  }
  return true;
}

function normalizeProviderToken(raw: unknown): string {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return '';
  const parts = s.split(':').filter(Boolean);
  if ((parts[0] === 'anivexa' || parts[0] === 'renime' || parts[0] === 'anivault') && parts[1]) {
    return `${parts[0]}:${parts[1]}`;
  }
  return parts[0] || s;
}

function isPlaceholderToken(raw: unknown): boolean {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return true;
  return /^(?:unknown|undefined|null|none|n\/a|embed|embed\s*server|server|anivexa(?:\s+api)?\s+unknown|api\s+unknown|anime\s*stream)$/i.test(
    s
  );
}

export interface DirectEmbedFallbackInput {
  resolverResponse:
    | {
        success?: boolean;
        error?: string | null;
        data?: Record<string, any> | null;
      }
    | null
    | undefined;
  candidate: {
    id?: string;
    name?: string;
    provider?: string;
    category?: string;
    playbackType?: string;
    embedUrl?: string | null;
    streamUrl?: string | null;
  };
  expected: {
    title?: string;
    anilistId?: number;
    malId?: number;
    format?: string;
    episode: number;
    serversEpisode?: number;
    hasCanonicalMapping?: boolean;
  };
  safeEmbedUrl: string | null;
  doesPayloadMatchLockedAnime: (payload: any) => boolean;
}

export interface DirectEmbedFallbackDecision {
  allowed: boolean;
  reason?: string;
}

/**
 * Validates whether a direct embed candidate may be used after calling the
 * server-side resolver.
 *
 * Security & correctness invariants:
 * - An HTTP resolver error (`!res?.success || !res?.data`) NEVER counts as verification.
 * - `candidate.embedUrl` is NEVER loaded merely because an error string omits "mismatch".
 * - Anime identity, episode identity, selected server identity, and provider
 *   must all be validated.
 * - If an independently verified canonical mapping exists and `res.success === true`,
 *   missing optional metadata on `res.data` does not falsely block playback as
 *   long as no conflicting identity/episode/server/provider signals are present.
 */
export function shouldAllowDirectEmbedFallback(
  input: DirectEmbedFallbackInput
): DirectEmbedFallbackDecision {
  const { resolverResponse, candidate, expected, safeEmbedUrl, doesPayloadMatchLockedAnime } = input;

  if (!safeEmbedUrl) {
    return { allowed: false, reason: 'No safe embed URL is available for this server.' };
  }

  const isEmbedCandidate = candidate.category === 'embed' || candidate.playbackType === 'iframe';
  if (!isEmbedCandidate) {
    return { allowed: false, reason: 'Selected server is not an embed server.' };
  }

  // 1. Resolver HTTP call must have succeeded with a data payload
  const dCheck = resolverResponse?.data;
  if (!resolverResponse?.success || !dCheck || typeof dCheck !== 'object') {
    return {
      allowed: false,
      reason:
        String(resolverResponse?.error || '').trim() ||
        'Server identity could not be verified by the stream resolver.',
    };
  }

  // 2. Caller must have an established anime identity & positive integer episode
  const hasCallerAnimeIdentity = Boolean(
    expected.anilistId ||
      expected.malId ||
      (expected.title && !isPlaceholderToken(expected.title))
  );
  if (!hasCallerAnimeIdentity || !Number.isInteger(expected.episode) || expected.episode < 1) {
    return {
      allowed: false,
      reason: 'Cannot verify anime or episode identity for direct embed playback.',
    };
  }

  // 3. Episode identity must match across server discovery and resolver payload
  if (
    expected.serversEpisode !== undefined &&
    Number.isFinite(Number(expected.serversEpisode)) &&
    Number(expected.serversEpisode) !== expected.episode
  ) {
    return {
      allowed: false,
      reason: `Server list episode (${expected.serversEpisode}) does not match Episode ${expected.episode}.`,
    };
  }
  if (dCheck.episode !== undefined && dCheck.episode !== null && String(dCheck.episode).trim() !== '') {
    const resolvedEp = Number(dCheck.episode);
    if (!Number.isFinite(resolvedEp) || resolvedEp !== expected.episode) {
      return {
        allowed: false,
        reason: `Resolved embed episode (${dCheck.episode}) does not match Episode ${expected.episode}.`,
      };
    }
  }

  // 4. Selected server identity & provider alignment
  const candId = String(candidate.id || '').trim();
  const candProvider = String(candidate.provider || '').trim();
  const candName = String(candidate.name || '').trim();
  if (!candProvider || isPlaceholderToken(candProvider)) {
    return { allowed: false, reason: 'Selected server is missing a valid provider identity.' };
  }
  if (!candId && isPlaceholderToken(candName)) {
    return { allowed: false, reason: 'Selected server is missing a valid server identity.' };
  }
  if (dCheck.provider) {
    const candBase = normalizeProviderToken(candProvider);
    const respBase = normalizeProviderToken(dCheck.provider);
    if (candBase && respBase && candBase !== respBase) {
      return {
        allowed: false,
        reason: `Resolved provider (${dCheck.provider}) does not match selected server provider (${candProvider}).`,
      };
    }
  }
  if (dCheck.serverId && candId && String(dCheck.serverId).trim().toLowerCase() !== candId.toLowerCase()) {
    return {
      allowed: false,
      reason: `Resolved server ID (${dCheck.serverId}) does not match selected server (${candId}).`,
    };
  }

  // 5. Explicit ID or format conflict on payload always fails
  const respAl = dCheck.anilistId ?? dCheck.al_id;
  if (expected.anilistId && respAl !== undefined && respAl !== null && /^\d+$/.test(String(respAl))) {
    if (Number(respAl) !== expected.anilistId) {
      return { allowed: false, reason: 'Resolved embed AniList ID conflicts with locked anime.' };
    }
  }
  const respMal = dCheck.malId ?? dCheck.mal_id;
  if (expected.malId && respMal !== undefined && respMal !== null && /^\d+$/.test(String(respMal))) {
    if (Number(respMal) !== expected.malId) {
      return { allowed: false, reason: 'Resolved embed MAL ID conflicts with locked anime.' };
    }
  }

  // 6. Verify anime identity match; allow absent optional metadata ONLY when an
  // independently verified canonical mapping exists and no conflicts occurred above.
  const lockedMatch = doesPayloadMatchLockedAnime(dCheck);
  if (!lockedMatch) {
    const hasRespTitle = Boolean(
      dCheck.animeTitle ||
        dCheck.title ||
        dCheck.anime ||
        dCheck.matchedTitle ||
        dCheck.englishTitle ||
        dCheck.romajiTitle ||
        dCheck.japaneseTitle
    );
    const canTrustCanonicalMapping = Boolean(
      expected.hasCanonicalMapping &&
        (expected.anilistId || expected.malId) &&
        !hasRespTitle &&
        (!respAl || Number(respAl) === expected.anilistId) &&
        (!respMal || Number(respMal) === expected.malId)
    );
    if (!canTrustCanonicalMapping) {
      return {
        allowed: false,
        reason: 'Resolved embed failed anime identity verification.',
      };
    }
  }

  return { allowed: true };
}
