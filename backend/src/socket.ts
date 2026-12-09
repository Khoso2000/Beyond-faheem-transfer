import type { Server as HttpServer } from 'node:http';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import type { ServerConfig } from './config.ts';
import { DeviceRegistry } from './devices.ts';
import { SlidingWindowRateLimiter } from './rateLimit.ts';
import { RoomManager } from './rooms.ts';
import { SecurityMonitor, type SecurityEventType } from './securityMonitor.ts';
import {
  buildIceBundle,
  detectTurnProtocol,
  type EphemeralIceBundle,
  type IceProtocol,
  TurnRelayMonitor,
} from './turn.ts';
import {
  isValidPairingCode,
  isValidQrToken,
  isValidRoomId,
  isValidWebRTCSignal,
  normalizePairingCode,
  normalizeRoomId,
  parseQrPairingPayload,
} from './validation.ts';

export interface SignalingContext {
  io: SocketIOServer;
  devices: DeviceRegistry;
  rooms: RoomManager;
  turnMonitor: TurnRelayMonitor;
  securityMonitor: SecurityMonitor;
  cleanupTimer: ReturnType<typeof setInterval>;
}

export function buildQrPayload(roomId: string, qrToken: string): string {
  return `beyondfaheem://pair?room=${encodeURIComponent(roomId)}&token=${encodeURIComponent(qrToken)}`;
}

export function attachSignalingServer(
  httpServer: HttpServer,
  config: ServerConfig
): SignalingContext {
  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: config.corsOrigins === '*' ? true : config.corsOrigins,
      methods: ['GET', 'POST'],
      credentials: false,
    },
    maxHttpBufferSize: 96 * 1024, // 96 KB cap — signaling & ECDH public keys only, never file bytes
    pingInterval: 20_000,
    pingTimeout: 15_000,
  });

  const devices = new DeviceRegistry();
  const rooms = new RoomManager({
    roomTtlMs: config.roomTtlMs,
    pairingCodeTtlMs: config.pairingCodeTtlMs,
    pairingMaxAttempts: config.pairingMaxAttempts,
  });
  const turnMonitor = new TurnRelayMonitor({
    bandwidthAlertThresholdBytes: config.turnBandwidthAlertBytes,
    maxCredentialsPerMinute: config.turnMaxCredentialsPerMinute,
  });
  const securityMonitor = new SecurityMonitor();

  const socketRateLimiter = new SlidingWindowRateLimiter(30_000, 60);
  const webrtcSignalLimiter = new SlidingWindowRateLimiter(30_000, 400);

  const broadcastDeviceList = () => {
    io.emit('devices:updated', {
      devices: devices.listOnlineDevices(),
      timestamp: Date.now(),
    });
  };

  const getIceConfiguration = (subjectId: string): EphemeralIceBundle => {
    return buildIceBundle(config, subjectId, { includeTurnCredentials: true });
  };

  io.on('connection', (socket: Socket) => {
    const checkLimit = (): boolean => {
      const hit = socketRateLimiter.consume(socket.id);
      if (!hit.allowed) {
        socket.emit('signaling:error', {
          message: 'Rate limit exceeded. Please slow down signaling requests.',
        });
        return false;
      }
      return true;
    };

    socket.on('device:register', (payload: unknown, ack?: (res: unknown) => void) => {
      if (!checkLimit()) return;
      const data = (payload && typeof payload === 'object' ? payload : {}) as Record<
        string,
        unknown
      >;

      const result = devices.registerDevice({
        socketId: socket.id,
        preferredName: data.preferredName,
        deviceType: data.deviceType,
        osHint: typeof data.osLabel === 'string' ? data.osLabel : undefined,
        browserHint:
          typeof data.browserLabel === 'string' ? data.browserLabel : undefined,
        reconnectToken: data.reconnectToken,
      });

      if (config.turnConfigured) {
        turnMonitor.recordCredentialIssued(result.device.deviceId);
      }

      const response = {
        ok: true,
        device: result.device,
        reconnectToken: result.reconnectToken,
        sessionAuthToken: result.sessionAuthToken,
        isReconnected: result.isReconnected,
        iceConfig: getIceConfiguration(result.device.deviceId),
        onlineDevices: devices.listOnlineDevices(),
      };

      socket.emit('device:registered', response);
      broadcastDeviceList();
      if (typeof ack === 'function') ack(response);
    });

    socket.on('device:rename', (payload: unknown, ack?: (res: unknown) => void) => {
      if (!checkLimit()) return;
      const data = (payload && typeof payload === 'object' ? payload : {}) as Record<
        string,
        unknown
      >;
      const updated = devices.renameDevice(socket.id, data.name);
      if (!updated) {
        const err = { ok: false, message: 'Device name must be 2–40 valid characters.' };
        if (typeof ack === 'function') ack(err);
        return;
      }

      const affectedRooms = rooms.updateMemberInfo(updated);
      for (const roomId of affectedRooms) {
        const snap = rooms.getRoomSnapshot(roomId, false);
        if (snap) {
          io.to(roomId).emit('room:updated', { room: snap });
        }
      }

      broadcastDeviceList();
      if (typeof ack === 'function') ack({ ok: true, device: updated });
    });

    socket.on('device:list', (_payload: unknown, ack?: (res: unknown) => void) => {
      if (!checkLimit()) return;
      const list = devices.listOnlineDevices();
      if (typeof ack === 'function') ack({ ok: true, devices: list });
    });

    socket.on('room:create', (_payload: unknown, ack?: (res: unknown) => void) => {
      if (!checkLimit()) return;
      const currentDevice = devices.getBySocketId(socket.id);
      if (!currentDevice) {
        if (typeof ack === 'function') {
          ack({ ok: false, message: 'Device must register before creating a room.' });
        }
        return;
      }

      // Leave previous Socket.IO room if any
      if (currentDevice.currentRoomId) {
        socket.leave(currentDevice.currentRoomId);
        const leaveOutcome = rooms.leaveRoom(
          currentDevice.currentRoomId,
          currentDevice.deviceId
        );
        if (leaveOutcome.closed) {
          for (const member of leaveOutcome.remainingMembers) {
            devices.setDeviceRoom(member.deviceId, null);
            const memberSock = devices.getSocketId(member.deviceId);
            if (memberSock) {
              io.to(memberSock).emit('room:closed', {
                roomId: currentDevice.currentRoomId,
                reason: 'Host started a new room.',
              });
            }
          }
        }
      }

      const { room, qrToken } = rooms.createRoom(currentDevice);
      devices.setDeviceRoom(currentDevice.deviceId, room.roomId);
      socket.join(room.roomId);

      const qrPayload = buildQrPayload(room.roomId, qrToken.token);
      const response = {
        ok: true,
        room,
        qrPayload,
        qrTokenExpiresAt: qrToken.expiresAt,
      };

      broadcastDeviceList();
      if (typeof ack === 'function') ack(response);
    });

    socket.on('room:validate', (payload: unknown, ack?: (res: unknown) => void) => {
      if (!checkLimit()) return;
      const data = (payload && typeof payload === 'object' ? payload : {}) as Record<
        string,
        unknown
      >;

      let roomId = normalizeRoomId(data.roomId);
      let pairingCode = normalizePairingCode(data.pairingCode);
      let qrToken = typeof data.qrToken === 'string' ? data.qrToken.trim() : '';

      if (typeof data.qrRaw === 'string') {
        const parsed = parseQrPairingPayload(data.qrRaw);
        if (!parsed) {
          securityMonitor.record('qr_token_failure', 'Invalid QR pairing payload format');
          if (typeof ack === 'function') {
            ack({ ok: false, message: 'Invalid Beyond Faheem QR pairing code.' });
          }
          return;
        }
        roomId = parsed.roomId;
        qrToken = parsed.qrToken ?? '';
        pairingCode = parsed.pairingCode ?? '';
      }

      if (!isValidRoomId(roomId)) {
        securityMonitor.record('invalid_room_access', 'Invalid Room ID format submitted');
        if (typeof ack === 'function') {
          ack({ ok: false, message: 'Invalid Room ID format (expected BF-XXXX-XXXX).' });
        }
        return;
      }

      const snap = rooms.getRoomSnapshot(roomId, false);
      if (!snap) {
        securityMonitor.record('invalid_room_access', 'Lookup on missing or expired room');
        if (typeof ack === 'function') {
          ack({ ok: false, message: 'Room not found or has already expired.' });
        }
        return;
      }

      if (qrToken) {
        const tokenCheck = rooms.pairing.peekQrToken(roomId, qrToken);
        if (!tokenCheck.valid) {
          securityMonitor.record('qr_token_failure', tokenCheck.reason || 'QR token rejected');
          if (typeof ack === 'function') {
            ack({ ok: false, message: tokenCheck.reason });
          }
          return;
        }
      }

      const host = snap.members.find((m) => m.deviceId === snap.hostDeviceId);
      const qrMeta = rooms.pairing.getQrTokenForRoom(roomId);
      if (typeof ack === 'function') {
        ack({
          ok: true,
          roomId: snap.roomId,
          qrToken: isValidQrToken(qrToken) ? qrToken : undefined,
          qrTokenExpiresAt: qrMeta?.expiresAt,
          pairingCode: isValidPairingCode(pairingCode) ? pairingCode : undefined,
          hostName: host?.name ?? 'Unknown Host',
          memberCount: snap.members.length,
          expiresAt: snap.expiresAt,
        });
      }
    });

    socket.on('room:join_request', (payload: unknown, ack?: (res: unknown) => void) => {
      if (!checkLimit()) return;
      const requester = devices.getBySocketId(socket.id);
      if (!requester) {
        if (typeof ack === 'function') {
          ack({ ok: false, message: 'Device not registered.' });
        }
        return;
      }

      const data = (payload && typeof payload === 'object' ? payload : {}) as Record<
        string,
        unknown
      >;
      const roomId = normalizeRoomId(data.roomId);
      const submittedCode = normalizePairingCode(data.pairingCode);
      const submittedQrToken =
        typeof data.qrToken === 'string' ? data.qrToken.trim() : '';
      const method = data.method === 'qr' ? 'qr' : 'code';

      if (!isValidRoomId(roomId)) {
        securityMonitor.record('invalid_room_access', 'Malformed room ID on join request');
        if (typeof ack === 'function') {
          ack({ ok: false, message: 'Enter a valid Room ID (e.g. BF-XXXX-XXXX).' });
        }
        return;
      }

      const joinCheck = rooms.canJoinRoom(roomId, requester.deviceId);
      if (!joinCheck.ok) {
        securityMonitor.record('invalid_room_access', joinCheck.reason || 'Join denied');
        if (typeof ack === 'function') {
          ack({ ok: false, message: joinCheck.reason });
        }
        return;
      }

      if (method === 'qr') {
        if (!isValidQrToken(submittedQrToken)) {
          securityMonitor.record('qr_token_failure', 'Missing or invalid single-use QR token');
          if (typeof ack === 'function') {
            ack({ ok: false, message: 'Invalid or expired QR pairing token.' });
          }
          return;
        }
        const tokenCheck = rooms.pairing.consumeQrToken(
          roomId,
          submittedQrToken,
          requester.deviceId
        );
        if (!tokenCheck.valid) {
          securityMonitor.record(
            'qr_token_failure',
            tokenCheck.reason || 'QR token reuse or expiry detected'
          );
          if (typeof ack === 'function') {
            ack({ ok: false, message: tokenCheck.reason });
          }
          return;
        }

        // Rotate host QR token automatically after single-use consumption
        const nextQr = rooms.pairing.issueQrTokenForRoom(roomId);
        const snapForHost = rooms.getRoomSnapshot(roomId, false);
        const hostSock = snapForHost
          ? devices.getSocketId(snapForHost.hostDeviceId)
          : null;
        if (hostSock) {
          io.to(hostSock).emit('room:qr_refreshed', {
            roomId,
            qrPayload: buildQrPayload(roomId, nextQr.token),
            qrTokenExpiresAt: nextQr.expiresAt,
          });
        }
      } else {
        if (!isValidPairingCode(submittedCode)) {
          securityMonitor.record('failed_pairing_attempt', 'Invalid 6-digit code format');
          if (typeof ack === 'function') {
            ack({ ok: false, message: 'Enter a valid 6-digit pairing code.' });
          }
          return;
        }

        const codeCheck = rooms.pairing.verifyCode(roomId, submittedCode);
        if (!codeCheck.valid) {
          securityMonitor.record(
            'failed_pairing_attempt',
            codeCheck.reason || 'Pairing code verification failed'
          );
          const roomSnap = rooms.getRoomSnapshot(roomId, true);
          if (roomSnap) {
            const hostSock = devices.getSocketId(roomSnap.hostDeviceId);
            if (hostSock) {
              io.to(hostSock).emit('room:code_status', {
                roomId,
                locked: Boolean(roomSnap.pairingCodeLocked),
              });
            }
          }
          if (typeof ack === 'function') {
            ack({
              ok: false,
              message: codeCheck.reason,
              remainingAttempts: codeCheck.remainingAttempts,
            });
          }
          return;
        }
      }

      const roomSnap = rooms.getRoomSnapshot(roomId, false)!;
      const hostSocketId = devices.getSocketId(roomSnap.hostDeviceId);
      if (!hostSocketId) {
        if (typeof ack === 'function') {
          ack({ ok: false, message: 'Room host is currently offline.' });
        }
        return;
      }

      const pairingReq = rooms.pairing.createPairingRequest({
        roomId,
        hostDeviceId: roomSnap.hostDeviceId,
        requester,
        method,
      });

      io.to(hostSocketId).emit('pairing:request', {
        requestId: pairingReq.requestId,
        roomId: pairingReq.roomId,
        requester: pairingReq.requester,
        method: pairingReq.method,
        expiresAt: pairingReq.expiresAt,
      });

      if (typeof ack === 'function') {
        ack({
          ok: true,
          requestId: pairingReq.requestId,
          roomId,
          message: 'Pairing request sent to host. Waiting for approval.',
        });
      }
    });

    socket.on('pairing:direct_request', (payload: unknown, ack?: (res: unknown) => void) => {
      if (!checkLimit()) return;
      const requester = devices.getBySocketId(socket.id);
      if (!requester) {
        if (typeof ack === 'function') ack({ ok: false, message: 'Device not registered.' });
        return;
      }

      const data = (payload && typeof payload === 'object' ? payload : {}) as Record<
        string,
        unknown
      >;
      const targetDeviceId = typeof data.targetDeviceId === 'string' ? data.targetDeviceId : '';
      const targetDevice = devices.getByDeviceId(targetDeviceId);

      if (!targetDevice || targetDevice.status !== 'online') {
        if (typeof ack === 'function') {
          ack({ ok: false, message: 'Selected device is no longer online.' });
        }
        return;
      }

      if (targetDevice.deviceId === requester.deviceId) {
        if (typeof ack === 'function') {
          ack({ ok: false, message: 'Cannot pair with the same browser session.' });
        }
        return;
      }

      if (!targetDevice.currentRoomId) {
        if (typeof ack === 'function') {
          ack({
            ok: false,
            message: `${targetDevice.name} has not opened a room yet. Ask them to create a room or share their Room ID.`,
          });
        }
        return;
      }

      const roomSnap = rooms.getRoomSnapshot(targetDevice.currentRoomId, false);
      if (!roomSnap || roomSnap.hostDeviceId !== targetDevice.deviceId) {
        if (typeof ack === 'function') {
          ack({
            ok: false,
            message: `${targetDevice.name} is not hosting an open room.`,
          });
        }
        return;
      }

      const joinCheck = rooms.canJoinRoom(roomSnap.roomId, requester.deviceId);
      if (!joinCheck.ok) {
        if (typeof ack === 'function') ack({ ok: false, message: joinCheck.reason });
        return;
      }

      const targetSocketId = devices.getSocketId(targetDevice.deviceId);
      if (!targetSocketId) {
        if (typeof ack === 'function') ack({ ok: false, message: 'Target device is offline.' });
        return;
      }

      const pairingReq = rooms.pairing.createPairingRequest({
        roomId: roomSnap.roomId,
        hostDeviceId: targetDevice.deviceId,
        requester,
        method: 'direct',
      });

      io.to(targetSocketId).emit('pairing:request', {
        requestId: pairingReq.requestId,
        roomId: pairingReq.roomId,
        requester: pairingReq.requester,
        method: 'direct',
        expiresAt: pairingReq.expiresAt,
      });

      if (typeof ack === 'function') {
        ack({
          ok: true,
          requestId: pairingReq.requestId,
          roomId: roomSnap.roomId,
          message: `Connection request sent to ${targetDevice.name}.`,
        });
      }
    });

    socket.on('pairing:respond', (payload: unknown, ack?: (res: unknown) => void) => {
      if (!checkLimit()) return;
      const hostDevice = devices.getBySocketId(socket.id);
      if (!hostDevice) {
        if (typeof ack === 'function') ack({ ok: false, message: 'Device not registered.' });
        return;
      }

      const data = (payload && typeof payload === 'object' ? payload : {}) as Record<
        string,
        unknown
      >;
      const requestId = typeof data.requestId === 'string' ? data.requestId : '';
      const decision = data.decision === 'accepted' ? 'accepted' : 'rejected';

      const resolved = rooms.pairing.resolvePairingRequest(
        requestId,
        hostDevice.deviceId,
        decision
      );

      if (!resolved.ok || !resolved.request) {
        if (typeof ack === 'function') ack({ ok: false, message: resolved.reason });
        return;
      }

      const req = resolved.request;
      const requesterSocketId = devices.getSocketId(req.requester.deviceId);

      if (decision === 'rejected') {
        if (requesterSocketId) {
          io.to(requesterSocketId).emit('pairing:rejected', {
            requestId: req.requestId,
            roomId: req.roomId,
            reason: 'The host declined the connection request.',
          });
        }
        if (typeof ack === 'function') ack({ ok: true, decision: 'rejected' });
        return;
      }

      // Host accepted: admit requester to the room
      const latestRequester = devices.getByDeviceId(req.requester.deviceId);
      if (!latestRequester) {
        if (typeof ack === 'function') {
          ack({ ok: false, message: 'Requesting device disconnected before approval.' });
        }
        return;
      }

      const added = rooms.addMemberToRoom(req.roomId, latestRequester);
      if (!added.ok || !added.room) {
        if (requesterSocketId) {
          io.to(requesterSocketId).emit('pairing:rejected', {
            requestId: req.requestId,
            roomId: req.roomId,
            reason: added.reason || 'Could not join room.',
          });
        }
        if (typeof ack === 'function') ack({ ok: false, message: added.reason });
        return;
      }

      devices.setDeviceRoom(latestRequester.deviceId, req.roomId);

      if (requesterSocketId) {
        const reqSocket = io.sockets.sockets.get(requesterSocketId);
        reqSocket?.join(req.roomId);
        io.to(requesterSocketId).emit('pairing:approved', {
          requestId: req.requestId,
          room: added.room,
        });
      }

      // Send updated room members to everyone in the room (and host keeps secret code via own state)
      io.to(req.roomId).emit('room:updated', { room: added.room });
      broadcastDeviceList();

      if (typeof ack === 'function') {
        ack({ ok: true, decision: 'accepted', room: added.room });
      }
    });

    socket.on('room:rotate_code', (_payload: unknown, ack?: (res: unknown) => void) => {
      if (!checkLimit()) return;
      const hostDevice = devices.getBySocketId(socket.id);
      if (!hostDevice || !hostDevice.currentRoomId) {
        if (typeof ack === 'function') ack({ ok: false, message: 'No active room hosted.' });
        return;
      }

      const snap = rooms.getRoomSnapshot(hostDevice.currentRoomId, false);
      if (!snap || snap.hostDeviceId !== hostDevice.deviceId) {
        if (typeof ack === 'function') {
          ack({ ok: false, message: 'Only the room host can rotate the pairing code.' });
        }
        return;
      }

      rooms.pairing.issueCodeForRoom(snap.roomId);
      const nextQr = rooms.pairing.issueQrTokenForRoom(snap.roomId);
      const updatedSnap = rooms.getRoomSnapshot(snap.roomId, true);
      const qrPayload = buildQrPayload(snap.roomId, nextQr.token);

      if (typeof ack === 'function') {
        ack({
          ok: true,
          room: updatedSnap,
          qrPayload,
          qrTokenExpiresAt: nextQr.expiresAt,
        });
      }
    });

    socket.on('room:refresh_qr', (_payload: unknown, ack?: (res: unknown) => void) => {
      if (!checkLimit()) return;
      const hostDevice = devices.getBySocketId(socket.id);
      if (!hostDevice || !hostDevice.currentRoomId) {
        if (typeof ack === 'function') ack({ ok: false, message: 'No active room hosted.' });
        return;
      }

      const snap = rooms.getRoomSnapshot(hostDevice.currentRoomId, false);
      if (!snap || snap.hostDeviceId !== hostDevice.deviceId) {
        if (typeof ack === 'function') {
          ack({ ok: false, message: 'Only the room host can refresh the QR pairing token.' });
        }
        return;
      }

      const nextQr = rooms.pairing.issueQrTokenForRoom(snap.roomId);
      const updatedSnap = rooms.getRoomSnapshot(snap.roomId, true);
      const qrPayload = buildQrPayload(snap.roomId, nextQr.token);

      if (typeof ack === 'function') {
        ack({
          ok: true,
          room: updatedSnap,
          qrPayload,
          qrTokenExpiresAt: nextQr.expiresAt,
        });
      }
    });

    socket.on('session:revoke', (payload: unknown, ack?: (res: unknown) => void) => {
      if (!checkLimit()) return;
      const device = devices.getBySocketId(socket.id);
      if (!device) {
        if (typeof ack === 'function') ack({ ok: false, message: 'Device not registered.' });
        return;
      }

      const data = (payload && typeof payload === 'object' ? payload : {}) as Record<
        string,
        unknown
      >;
      const reason =
        typeof data.reason === 'string' && data.reason.trim()
          ? data.reason.trim().slice(0, 120)
          : 'Secure session revoked by participant.';

      const roomId = device.currentRoomId;
      let nextAuthToken: string | null = null;
      nextAuthToken = devices.rotateSessionAuthToken(device.deviceId);
      turnMonitor.clearDeviceSessions(device.deviceId);
      securityMonitor.record('session_revoked', reason);

      if (roomId) {
        const revoked = rooms.revokeRoomSession(roomId);
        for (const memberId of revoked.memberIds) {
          devices.setDeviceRoom(memberId, null);
          devices.rotateSessionAuthToken(memberId);
          turnMonitor.clearDeviceSessions(memberId);
          const memberSock = devices.getSocketId(memberId);
          if (memberSock) {
            io.sockets.sockets.get(memberSock)?.leave(roomId);
            io.to(memberSock).emit('session:revoked', {
              roomId,
              revokedByDeviceId: device.deviceId,
              reason,
            });
          }
        }
        broadcastDeviceList();
      }

      if (typeof ack === 'function') {
        ack({
          ok: true,
          sessionAuthToken: nextAuthToken ?? undefined,
          reason,
        });
      }
    });

    socket.on('security:report_event', (payload: unknown, ack?: (res: unknown) => void) => {
      if (!checkLimit()) return;
      const device = devices.getBySocketId(socket.id);
      if (!device) {
        if (typeof ack === 'function') ack({ ok: false });
        return;
      }
      const data = (payload && typeof payload === 'object' ? payload : {}) as Record<
        string,
        unknown
      >;
      const allowedTypes = new Set<SecurityEventType>([
        'encryption_failure',
        'integrity_failure',
        'identity_mismatch',
      ]);
      const rawType = data.type as SecurityEventType;
      if (!allowedTypes.has(rawType)) {
        if (typeof ack === 'function') ack({ ok: false });
        return;
      }
      const note =
        typeof data.message === 'string' && data.message.trim()
          ? data.message.trim().slice(0, 120)
          : `Client reported ${rawType}`;
      securityMonitor.record(rawType, note);
      if (typeof ack === 'function') ack({ ok: true });
    });

    socket.on('room:leave', (_payload: unknown, ack?: (res: unknown) => void) => {
      if (!checkLimit()) return;
      const device = devices.getBySocketId(socket.id);
      if (!device || !device.currentRoomId) {
        if (typeof ack === 'function') ack({ ok: true });
        return;
      }

      const roomId = device.currentRoomId;
      socket.leave(roomId);
      const outcome = rooms.leaveRoom(roomId, device.deviceId);
      devices.setDeviceRoom(device.deviceId, null);

      if (outcome.closed) {
        for (const member of outcome.remainingMembers) {
          devices.setDeviceRoom(member.deviceId, null);
          const memberSock = devices.getSocketId(member.deviceId);
          if (memberSock) {
            io.sockets.sockets.get(memberSock)?.leave(roomId);
            io.to(memberSock).emit('room:closed', {
              roomId,
              reason: 'Host left and closed the room.',
            });
          }
        }
      } else if (outcome.room) {
        io.to(roomId).emit('room:updated', { room: outcome.room });
      }

      broadcastDeviceList();
      if (typeof ack === 'function') ack({ ok: true });
    });

    // Phase 3 & 6 WebRTC & E2EE key-exchange signaling relay (strictly gated to verified room co-members)
    socket.on('webrtc:signal', (payload: unknown, ack?: (res: unknown) => void) => {
      const hit = webrtcSignalLimiter.consume(socket.id);
      if (!hit.allowed) {
        if (typeof ack === 'function') {
          ack({ ok: false, message: 'WebRTC signaling rate limit exceeded.' });
        }
        return;
      }
      const sender = devices.getBySocketId(socket.id);
      if (!sender) {
        if (typeof ack === 'function') ack({ ok: false, message: 'Device not registered.' });
        return;
      }

      if (!isValidWebRTCSignal(payload)) {
        if (typeof ack === 'function') ack({ ok: false, message: 'Invalid WebRTC signal payload.' });
        return;
      }

      if (!rooms.areRoomPeers(payload.roomId, sender.deviceId, payload.targetDeviceId)) {
        securityMonitor.record(
          'unauthorized_connection',
          'Blocked signaling attempt between non-room devices'
        );
        if (typeof ack === 'function') {
          ack({ ok: false, message: 'Unauthorized WebRTC signaling target.' });
        }
        return;
      }

      const targetSocketId = devices.getSocketId(payload.targetDeviceId);
      if (!targetSocketId) {
        if (typeof ack === 'function') ack({ ok: false, message: 'Target peer is offline.' });
        return;
      }

      io.to(targetSocketId).emit('webrtc:signal', {
        fromDeviceId: sender.deviceId,
        roomId: payload.roomId,
        signalType: payload.signalType,
        payload: payload.payload,
      });

      if (typeof ack === 'function') ack({ ok: true });
    });

    socket.on('device:heartbeat', (_payload: unknown, ack?: (res: unknown) => void) => {
      const updated = devices.touchHeartbeat(socket.id);
      if (!updated) {
        if (typeof ack === 'function') ack({ ok: false });
        return;
      }
      if (typeof ack === 'function') ack({ ok: true, serverTime: Date.now() });
    });

    socket.on(
      'turn:refresh_credentials',
      (payload: unknown, ack?: (res: unknown) => void) => {
        if (!checkLimit()) return;
        const device = devices.getBySocketId(socket.id);
        if (!device) {
          if (typeof ack === 'function') {
            ack({ ok: false, message: 'Device not registered.' });
          }
          return;
        }

        const data = (payload && typeof payload === 'object' ? payload : {}) as Record<
          string,
          unknown
        >;
        const requestedRoom = normalizeRoomId(data.roomId);
        if (
          requestedRoom &&
          (!isValidRoomId(requestedRoom) ||
            device.currentRoomId !== requestedRoom)
        ) {
          securityMonitor.record(
            'turn_auth_failure',
            'Unauthorized room TURN credential refresh denied'
          );
          if (typeof ack === 'function') {
            ack({ ok: false, message: 'Not authorized for requested room.' });
          }
          return;
        }

        if (config.turnConfigured) {
          const check = turnMonitor.recordCredentialIssued(device.deviceId);
          if (!check.allowed) {
            securityMonitor.record(
              'turn_auth_failure',
              check.reason || 'TURN credential rate limit exceeded'
            );
            if (typeof ack === 'function') {
              ack({ ok: false, message: check.reason });
            }
            return;
          }
        }

        const subject = requestedRoom
          ? `${requestedRoom}-${device.deviceId}`
          : device.deviceId;
        const iceConfig = getIceConfiguration(subject);
        if (typeof ack === 'function') {
          ack({ ok: true, iceConfig });
        }
      }
    );

    socket.on('turn:report_usage', (payload: unknown, ack?: (res: unknown) => void) => {
      if (!checkLimit()) return;
      const device = devices.getBySocketId(socket.id);
      if (!device) {
        if (typeof ack === 'function') ack({ ok: false });
        return;
      }

      const data = (payload && typeof payload === 'object' ? payload : {}) as Record<
        string,
        unknown
      >;
      const roomId = normalizeRoomId(data.roomId || device.currentRoomId || 'UNROOMED');

      if (data.failedAllocation) {
        const reason =
          typeof data.failureReason === 'string'
            ? data.failureReason
            : 'TURN relay allocation failed on client.';
        turnMonitor.recordRelayFailure(device.deviceId, roomId, reason);
        if (typeof ack === 'function') {
          ack({ ok: true, metrics: turnMonitor.getSnapshot() });
        }
        return;
      }

      const delta =
        typeof data.relayBytesDelta === 'number' ? data.relayBytesDelta : 0;
      const rawProto =
        typeof data.relayProtocol === 'string' ? data.relayProtocol.toLowerCase() : '';
      const protocol: IceProtocol =
        rawProto === 'tls' || rawProto === 'tcp' || rawProto === 'udp'
          ? rawProto
          : detectTurnProtocol(config.turnServerUrl || '');

      const outcome = turnMonitor.recordRelayUsage({
        deviceId: device.deviceId,
        roomId,
        relayBytesDelta: delta,
        protocol,
        active: data.active !== false,
      });

      if (outcome.bandwidthAlertJustTriggered) {
        io.emit('turn:bandwidth_alert', {
          totalRelayBytes: outcome.snapshot.totalRelayBytes,
          thresholdBytes: outcome.snapshot.bandwidthAlertThresholdBytes,
          message:
            'TURN relay bandwidth usage exceeded the configured monitoring threshold.',
        });
      }

      if (typeof ack === 'function') {
        ack({ ok: true, metrics: outcome.snapshot });
      }
    });

    socket.on('disconnect', () => {
      const disconnected = devices.disconnectBySocket(socket.id);
      if (!disconnected) return;

      turnMonitor.clearDeviceSessions(disconnected.deviceId);

      const leaveResults = rooms.leaveAllRooms(disconnected.deviceId);
      for (const result of leaveResults) {
        if (result.closed) {
          for (const member of result.remainingMembers) {
            devices.setDeviceRoom(member.deviceId, null);
            const memberSock = devices.getSocketId(member.deviceId);
            if (memberSock) {
              io.sockets.sockets.get(memberSock)?.leave(result.roomId);
              io.to(memberSock).emit('room:closed', {
                roomId: result.roomId,
                reason: `${disconnected.name} disconnected and the room closed.`,
              });
            }
          }
        } else if (result.room) {
          io.to(result.roomId).emit('room:updated', { room: result.room });
        }
      }

      broadcastDeviceList();
    });
  });

  // Periodic room expiration & rate-limiter sweep
  const cleanupTimer = setInterval(() => {
    const expiredRooms = rooms.sweepExpiredRooms();
    if (expiredRooms.length > 0) {
      for (const exp of expiredRooms) {
        securityMonitor.record('expired_session', 'Room session expired automatically');
        for (const memberId of exp.memberIds) {
          devices.setDeviceRoom(memberId, null);
          const sockId = devices.getSocketId(memberId);
          if (sockId) {
            io.sockets.sockets.get(sockId)?.leave(exp.roomId);
            io.to(sockId).emit('room:expired', {
              roomId: exp.roomId,
              reason: 'Room session expired automatically.',
            });
          }
        }
      }
      broadcastDeviceList();
    }
    socketRateLimiter.sweepExpired();
    webrtcSignalLimiter.sweepExpired();
    devices.sweepStaleOfflineDevices();
    turnMonitor.sweepStale();
  }, 15_000);

  return { io, devices, rooms, turnMonitor, securityMonitor, cleanupTimer };
}
