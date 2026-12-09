import crypto from 'node:crypto';
import type { PublicDevice } from './devices.ts';
import type { PairingCodeRecord, QrTokenRecord } from './pairing.ts';
import { PairingManager } from './pairing.ts';

export interface RoomMember extends PublicDevice {
  role: 'host' | 'peer';
  joinedAt: number;
}

export interface RoomSnapshot {
  roomId: string;
  hostDeviceId: string;
  members: RoomMember[];
  createdAt: number;
  expiresAt: number;
  pairingCode?: string;
  pairingCodeExpiresAt?: number;
  pairingCodeLocked?: boolean;
  qrTokenExpiresAt?: number;
}

interface InternalRoom {
  roomId: string;
  hostDeviceId: string;
  members: Map<string, RoomMember>;
  revokedDeviceIds: Set<string>;
  createdAt: number;
  expiresAt: number;
}

const ROOM_CHARSET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function randomRoomBlock(length: number): string {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += ROOM_CHARSET[crypto.randomInt(0, ROOM_CHARSET.length)];
  }
  return out;
}

export class RoomManager {
  private readonly rooms = new Map<string, InternalRoom>();
  private readonly roomTtlMs: number;
  private readonly maxMembersPerRoom: number;
  readonly pairing: PairingManager;

  constructor(params: {
    roomTtlMs: number;
    pairingCodeTtlMs: number;
    pairingMaxAttempts: number;
    maxMembersPerRoom?: number;
  }) {
    this.roomTtlMs = params.roomTtlMs;
    this.maxMembersPerRoom = params.maxMembersPerRoom ?? 8;
    this.pairing = new PairingManager(
      params.pairingCodeTtlMs,
      params.pairingMaxAttempts
    );
  }

  createRoom(hostDevice: PublicDevice): {
    room: RoomSnapshot;
    pairingCode: PairingCodeRecord;
    qrToken: QrTokenRecord;
  } {
    // Cleanly remove host from any previous room before creating a new one
    this.leaveAllRooms(hostDevice.deviceId);

    let roomId = `BF-${randomRoomBlock(4)}-${randomRoomBlock(4)}`;
    while (this.rooms.has(roomId)) {
      roomId = `BF-${randomRoomBlock(4)}-${randomRoomBlock(4)}`;
    }

    const now = Date.now();
    const members = new Map<string, RoomMember>();
    members.set(hostDevice.deviceId, {
      ...hostDevice,
      currentRoomId: roomId,
      role: 'host',
      joinedAt: now,
    });

    const room: InternalRoom = {
      roomId,
      hostDeviceId: hostDevice.deviceId,
      members,
      revokedDeviceIds: new Set<string>(),
      createdAt: now,
      expiresAt: now + this.roomTtlMs,
    };

    this.rooms.set(roomId, room);
    const pairingCode = this.pairing.issueCodeForRoom(roomId);
    const qrToken = this.pairing.issueQrTokenForRoom(roomId);

    return {
      room: this.toSnapshot(room, true),
      pairingCode,
      qrToken,
    };
  }

  getRoom(roomId: string): InternalRoom | null {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    if (Date.now() > room.expiresAt) {
      this.closeRoom(roomId);
      return null;
    }
    return room;
  }

  getRoomSnapshot(roomId: string, includeSecretCode = false): RoomSnapshot | null {
    const room = this.getRoom(roomId);
    if (!room) return null;
    return this.toSnapshot(room, includeSecretCode);
  }

  canJoinRoom(roomId: string, deviceId: string): { ok: boolean; reason?: string } {
    const room = this.getRoom(roomId);
    if (!room) {
      return { ok: false, reason: 'Room not found or has expired.' };
    }
    if (room.revokedDeviceIds.has(deviceId)) {
      return { ok: false, reason: 'Session access was revoked for this room.' };
    }
    if (room.members.has(deviceId)) {
      return { ok: false, reason: 'This device is already a member of the room.' };
    }
    if (room.members.size >= this.maxMembersPerRoom) {
      return { ok: false, reason: 'Room has reached maximum capacity.' };
    }
    return { ok: true };
  }

  addMemberToRoom(roomId: string, device: PublicDevice): {
    ok: boolean;
    room?: RoomSnapshot;
    reason?: string;
  } {
    const check = this.canJoinRoom(roomId, device.deviceId);
    if (!check.ok) {
      return { ok: false, reason: check.reason };
    }

    // Leave any other active room first
    this.leaveAllRooms(device.deviceId);

    const room = this.rooms.get(roomId)!;
    const now = Date.now();
    room.members.set(device.deviceId, {
      ...device,
      currentRoomId: roomId,
      role: 'peer',
      joinedAt: now,
    });
    room.expiresAt = now + this.roomTtlMs;

    return {
      ok: true,
      room: this.toSnapshot(room, false),
    };
  }

  updateMemberInfo(device: PublicDevice): string[] {
    const affectedRooms: string[] = [];
    for (const room of this.rooms.values()) {
      const existing = room.members.get(device.deviceId);
      if (existing) {
        room.members.set(device.deviceId, {
          ...device,
          currentRoomId: room.roomId,
          role: existing.role,
          joinedAt: existing.joinedAt,
        });
        affectedRooms.push(room.roomId);
      }
    }
    return affectedRooms;
  }

  leaveRoom(roomId: string, deviceId: string): {
    closed: boolean;
    remainingMembers: RoomMember[];
    room: RoomSnapshot | null;
  } {
    const room = this.rooms.get(roomId);
    if (!room || !room.members.has(deviceId)) {
      return { closed: false, remainingMembers: [], room: null };
    }

    const leaving = room.members.get(deviceId)!;
    room.members.delete(deviceId);

    // If host leaves or room becomes empty, clean up the room
    if (leaving.role === 'host' || room.members.size === 0) {
      const remaining = Array.from(room.members.values());
      this.closeRoom(roomId);
      return { closed: true, remainingMembers: remaining, room: null };
    }

    return {
      closed: false,
      remainingMembers: Array.from(room.members.values()),
      room: this.toSnapshot(room, false),
    };
  }

  leaveAllRooms(deviceId: string): Array<{
    roomId: string;
    closed: boolean;
    remainingMembers: RoomMember[];
    room: RoomSnapshot | null;
  }> {
    const results: Array<{
      roomId: string;
      closed: boolean;
      remainingMembers: RoomMember[];
      room: RoomSnapshot | null;
    }> = [];

    for (const [roomId, room] of Array.from(this.rooms.entries())) {
      if (room.members.has(deviceId)) {
        const outcome = this.leaveRoom(roomId, deviceId);
        results.push({ roomId, ...outcome });
      }
    }
    return results;
  }

  areRoomPeers(roomId: string, deviceA: string, deviceB: string): boolean {
    const room = this.getRoom(roomId);
    if (!room) return false;
    return room.members.has(deviceA) && room.members.has(deviceB);
  }

  revokeRoomSession(roomId: string): { memberIds: string[] } {
    const room = this.rooms.get(roomId);
    if (!room) return { memberIds: [] };
    const memberIds = Array.from(room.members.keys());
    for (const id of memberIds) {
      room.revokedDeviceIds.add(id);
    }
    this.closeRoom(roomId);
    return { memberIds };
  }

  closeRoom(roomId: string): void {
    this.rooms.delete(roomId);
    this.pairing.deleteRoomCodes(roomId);
  }

  sweepExpiredRooms(): Array<{ roomId: string; memberIds: string[] }> {
    const now = Date.now();
    const expired: Array<{ roomId: string; memberIds: string[] }> = [];

    for (const [roomId, room] of Array.from(this.rooms.entries())) {
      if (now > room.expiresAt) {
        expired.push({
          roomId,
          memberIds: Array.from(room.members.keys()),
        });
        this.closeRoom(roomId);
      }
    }
    this.pairing.sweepExpiredRequests();
    return expired;
  }

  getActiveRoomCount(): number {
    return this.rooms.size;
  }

  private toSnapshot(room: InternalRoom, includeSecretCode: boolean): RoomSnapshot {
    const codeRecord = includeSecretCode
      ? this.pairing.getCodeForRoom(room.roomId)
      : null;
    const qrRecord = includeSecretCode
      ? this.pairing.getQrTokenForRoom(room.roomId)
      : null;

    return {
      roomId: room.roomId,
      hostDeviceId: room.hostDeviceId,
      members: Array.from(room.members.values()),
      createdAt: room.createdAt,
      expiresAt: room.expiresAt,
      ...(includeSecretCode && codeRecord
        ? {
            pairingCode: codeRecord.code,
            pairingCodeExpiresAt: codeRecord.expiresAt,
            pairingCodeLocked: codeRecord.locked,
          }
        : {}),
      ...(includeSecretCode && qrRecord
        ? { qrTokenExpiresAt: qrRecord.expiresAt }
        : {}),
    };
  }
}
