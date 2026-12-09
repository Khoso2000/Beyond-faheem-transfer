import type {
  CandidateRouteType,
  ConnectionTypeLabel,
  IceRelayProtocol,
  NetworkQualityRating,
} from '../types/transfer';
import { MAX_CHUNK_SIZE_BYTES, MIN_CHUNK_SIZE_BYTES } from './chunkProtocol.ts';

export interface ClassifiedConnectionRoute {
  routeType: CandidateRouteType;
  isDirectConnection: boolean;
  connectionTypeLabel: ConnectionTypeLabel;
  relayProtocol: IceRelayProtocol | null;
  selectedPairSummary: string | null;
}

function normalizeCandidateType(raw: unknown): CandidateRouteType {
  if (raw === 'host' || raw === 'srflx' || raw === 'prflx' || raw === 'relay') {
    return raw;
  }
  return 'unknown';
}

function normalizeRelayProtocol(raw: unknown): IceRelayProtocol | null {
  if (typeof raw !== 'string') return null;
  const lower = raw.toLowerCase();
  if (lower === 'tls' || lower === 'tcp' || lower === 'udp') {
    return lower;
  }
  if (lower === 'ssltcp') return 'tls';
  return null;
}

/**
 * Classifies the active nominated ICE candidate pair strictly.
 * Any session traversing a `relay` local or remote candidate is ALWAYS
 * classified as TURN Relay (`isDirectConnection: false`) and never labeled direct.
 */
export function classifyConnectionRoute(params: {
  localCandidateType?: unknown;
  remoteCandidateType?: unknown;
  localRelayProtocol?: unknown;
  localProtocol?: unknown;
}): ClassifiedConnectionRoute {
  const localType = normalizeCandidateType(params.localCandidateType);
  const remoteType = normalizeCandidateType(params.remoteCandidateType);
  const relayProto =
    normalizeRelayProtocol(params.localRelayProtocol) ??
    normalizeRelayProtocol(params.localProtocol);

  if (localType === 'relay' || remoteType === 'relay') {
    const protoSuffix = relayProto ? ` (${relayProto})` : '';
    return {
      routeType: 'relay',
      isDirectConnection: false,
      connectionTypeLabel: 'TURN Relay',
      relayProtocol: relayProto ?? 'udp',
      selectedPairSummary: `${localType} → ${remoteType}${protoSuffix}`,
    };
  }

  if (localType === 'host' && remoteType === 'host') {
    return {
      routeType: 'host',
      isDirectConnection: true,
      connectionTypeLabel: 'Direct P2P',
      relayProtocol: null,
      selectedPairSummary: 'host → host',
    };
  }

  if (
    localType === 'srflx' ||
    remoteType === 'srflx' ||
    localType === 'prflx' ||
    remoteType === 'prflx'
  ) {
    const effective: CandidateRouteType =
      remoteType === 'prflx' || localType === 'prflx' ? 'prflx' : 'srflx';
    return {
      routeType: effective,
      isDirectConnection: true,
      connectionTypeLabel: 'STUN-assisted P2P',
      relayProtocol: null,
      selectedPairSummary: `${localType} → ${remoteType}`,
    };
  }

  return {
    routeType: 'unknown',
    isDirectConnection: false,
    connectionTypeLabel: 'Unknown',
    relayProtocol: null,
    selectedPairSummary:
      localType !== 'unknown' || remoteType !== 'unknown'
        ? `${localType} → ${remoteType}`
        : null,
  };
}

/**
 * Evaluates connection quality strictly from real measured RTT & packet loss.
 * Never invents metrics when browser stats are unavailable.
 */
export function evaluateNetworkQuality(params: {
  roundTripTimeMs: number | null;
  packetLossPercent: number | null;
  routeType: CandidateRouteType;
}): NetworkQualityRating {
  const { roundTripTimeMs, packetLossPercent, routeType } = params;

  if (roundTripTimeMs === null && packetLossPercent === null) {
    return 'unknown';
  }

  if (
    (packetLossPercent !== null && packetLossPercent >= 3) ||
    (roundTripTimeMs !== null && roundTripTimeMs >= 280)
  ) {
    return 'poor';
  }

  if (
    (packetLossPercent !== null && packetLossPercent >= 1) ||
    (roundTripTimeMs !== null && roundTripTimeMs >= 150)
  ) {
    return 'fair';
  }

  if (
    roundTripTimeMs !== null &&
    roundTripTimeMs <= 60 &&
    (packetLossPercent === null || packetLossPercent < 0.3) &&
    routeType !== 'relay'
  ) {
    return 'excellent';
  }

  return 'good';
}

/**
 * Recommends a conservative WebRTC DataChannel chunk size bounded within
 * browser SCTP safety limits [8 KB, 64 KB].
 */
export function computeAdaptiveChunkSize(params: {
  currentChunkSize: number;
  networkQuality: NetworkQualityRating;
  roundTripTimeMs: number | null;
  routeType: CandidateRouteType;
}): number {
  const clampedCurrent = Math.min(
    MAX_CHUNK_SIZE_BYTES,
    Math.max(MIN_CHUNK_SIZE_BYTES, params.currentChunkSize)
  );

  if (
    params.networkQuality === 'poor' ||
    (params.roundTripTimeMs !== null && params.roundTripTimeMs >= 250)
  ) {
    return 16 * 1024;
  }

  if (params.networkQuality === 'fair') {
    return 16 * 1024;
  }

  if (
    params.networkQuality === 'excellent' &&
    params.routeType !== 'relay'
  ) {
    return 64 * 1024;
  }

  if (params.networkQuality === 'good') {
    return params.routeType === 'relay' ? 16 * 1024 : 32 * 1024;
  }

  return clampedCurrent;
}
