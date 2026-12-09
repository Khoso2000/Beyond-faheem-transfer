export type SecurityEventType =
  | 'failed_pairing_attempt'
  | 'invalid_room_access'
  | 'expired_session'
  | 'qr_token_failure'
  | 'encryption_failure'
  | 'integrity_failure'
  | 'unauthorized_connection'
  | 'turn_auth_failure'
  | 'session_revoked'
  | 'identity_mismatch';

export interface SecurityEventSummary {
  type: SecurityEventType;
  timestamp: number;
  message: string;
}

export interface SecurityMetricsSnapshot {
  failedPairingAttempts: number;
  invalidRoomAccessAttempts: number;
  expiredSessionsCount: number;
  qrTokenFailures: number;
  encryptionFailuresReported: number;
  integrityFailuresReported: number;
  unauthorizedConnectionAttempts: number;
  turnAuthFailures: number;
  revokedSessionsCount: number;
  identityMismatchReports: number;
  recentEvents: SecurityEventSummary[];
}

const MAX_RECENT_SECURITY_EVENTS = 50;

/**
 * Privacy-preserving security event tracker.
 * Stores aggregate counts and sanitized generic event categories ONLY.
 * Never logs file names, file bytes, private keys, pairing codes, or session secrets.
 */
export class SecurityMonitor {
  private failedPairingAttempts = 0;
  private invalidRoomAccessAttempts = 0;
  private expiredSessionsCount = 0;
  private qrTokenFailures = 0;
  private encryptionFailuresReported = 0;
  private integrityFailuresReported = 0;
  private unauthorizedConnectionAttempts = 0;
  private turnAuthFailures = 0;
  private revokedSessionsCount = 0;
  private identityMismatchReports = 0;
  private recentEvents: SecurityEventSummary[] = [];

  record(type: SecurityEventType, message: string): void {
    switch (type) {
      case 'failed_pairing_attempt':
        this.failedPairingAttempts += 1;
        break;
      case 'invalid_room_access':
        this.invalidRoomAccessAttempts += 1;
        break;
      case 'expired_session':
        this.expiredSessionsCount += 1;
        break;
      case 'qr_token_failure':
        this.qrTokenFailures += 1;
        break;
      case 'encryption_failure':
        this.encryptionFailuresReported += 1;
        break;
      case 'integrity_failure':
        this.integrityFailuresReported += 1;
        break;
      case 'unauthorized_connection':
        this.unauthorizedConnectionAttempts += 1;
        break;
      case 'turn_auth_failure':
        this.turnAuthFailures += 1;
        break;
      case 'session_revoked':
        this.revokedSessionsCount += 1;
        break;
      case 'identity_mismatch':
        this.identityMismatchReports += 1;
        break;
    }

    const sanitizedMsg = message.replace(/[\r\n\t]+/g, ' ').slice(0, 140);
    this.recentEvents.unshift({
      type,
      timestamp: Date.now(),
      message: sanitizedMsg,
    });
    if (this.recentEvents.length > MAX_RECENT_SECURITY_EVENTS) {
      this.recentEvents.length = MAX_RECENT_SECURITY_EVENTS;
    }
  }

  getSnapshot(): SecurityMetricsSnapshot {
    return {
      failedPairingAttempts: this.failedPairingAttempts,
      invalidRoomAccessAttempts: this.invalidRoomAccessAttempts,
      expiredSessionsCount: this.expiredSessionsCount,
      qrTokenFailures: this.qrTokenFailures,
      encryptionFailuresReported: this.encryptionFailuresReported,
      integrityFailuresReported: this.integrityFailuresReported,
      unauthorizedConnectionAttempts: this.unauthorizedConnectionAttempts,
      turnAuthFailures: this.turnAuthFailures,
      revokedSessionsCount: this.revokedSessionsCount,
      identityMismatchReports: this.identityMismatchReports,
      recentEvents: [...this.recentEvents],
    };
  }
}
