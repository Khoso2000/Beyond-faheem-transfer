import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Upload } from 'lucide-react';
import { DeviceConnectionSection } from './components/DeviceConnectionSection';
import { Footer, SupportTopic } from './components/Footer';
import { HeroSection } from './components/HeroSection';
import { Navbar } from './components/Navbar';
import { PairingRequestStack } from './components/PairingRequestStack';
import { PrivacyAndAboutSection } from './components/PrivacyAndAboutSection';
import { ReceiveFilesPanel } from './components/ReceiveFilesPanel';
import { SendFilesPanel } from './components/SendFilesPanel';
import { SupportModal } from './components/SupportModal';
import { ToastContainer } from './components/ToastContainer';
import { TransferDashboard } from './components/TransferDashboard';
import { RegisterAck, signalingClient } from './services/signalingClient';
import { transferStore } from './services/transferStore';
import { WebRTCFileTransferEngine } from './services/webrtcEngine';
import {
  ActiveRoom,
  IceConfiguration,
  IceTransportPolicyMode,
  IncomingPairingRequest,
  LocalDeviceProfile,
  OnlineDevice,
  PeerVerificationState,
  QueuedFile,
  ReceivedFileItem,
  SecurityPrivacySettings,
  SignalingStatus,
  ThemeMode,
  ToastNotification,
  ToastVariant,
  TransferHistoryEntry,
  TransferItem,
  WebRTCDiagnostics,
  WorkspaceTab,
} from './types/transfer';
import { detectLocalDevice, formatBytes } from './utils/formatters';
import { buildZipBlobFromEntries, triggerBrowserDownload } from './utils/zipDownloader';

function getInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'dark';
  const stored = window.localStorage.getItem('bf-transfer-theme');
  if (stored === 'light' || stored === 'dark') return stored;
  return 'dark';
}

const INITIAL_DIAGNOSTICS: WebRTCDiagnostics = {
  peerConnectionState: 'idle',
  iceConnectionState: 'idle',
  iceGatheringState: 'idle',
  dataChannelState: 'idle',
  routeType: 'unknown',
  connectionTypeLabel: 'Idle',
  isDirectConnection: false,
  relayProtocol: null,
  selectedPairSummary: null,
  roundTripTimeMs: null,
  packetLossPercent: null,
  availableOutgoingBitrateBps: null,
  networkQuality: 'unknown',
  iceTransportPolicy: 'all',
  adaptiveChunkMode: true,
  turnFallbackSuggested: false,
  relayAllocationFailed: false,
  turnCredentialExpiresAt: null,
  relayBytesTransferred: 0,
  remoteDeviceId: null,
  remoteDeviceName: null,
  chunkSizeBytes: 16384,
  speedLimitBps: null,
  concurrencyLimit: 1,
  bufferedAmountBytes: 0,
  e2eeStatus: 'idle',
  dtlsVerified: false,
  e2eeSessionKeyId: null,
  lastError: null,
};

const INITIAL_VERIFICATION: PeerVerificationState = {
  status: 'idle',
  peerTrust: 'unverified',
  remoteDeviceId: null,
  remoteDeviceName: null,
  localIdentityFingerprint: null,
  remoteIdentityFingerprint: null,
  previousTrustedFingerprint: null,
  safetyNumber: null,
  sessionKeyId: null,
  sessionEpoch: null,
  identityChangedWarning: false,
  dtlsVerified: false,
  lastHandshakeAt: null,
  errorMessage: null,
};

const DEFAULT_SECURITY_SETTINGS: SecurityPrivacySettings = {
  requirePeerVerification: false,
  inactivityTimeoutMinutes: 15,
  saveLocalHistory: true,
};

function getInitialSecuritySettings(): SecurityPrivacySettings {
  if (typeof window === 'undefined') return DEFAULT_SECURITY_SETTINGS;
  try {
    const raw = window.localStorage.getItem('bf-transfer-security-settings');
    if (!raw) return DEFAULT_SECURITY_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<SecurityPrivacySettings>;
    const timeout =
      parsed.inactivityTimeoutMinutes === 5 ||
      parsed.inactivityTimeoutMinutes === 15 ||
      parsed.inactivityTimeoutMinutes === 30
        ? parsed.inactivityTimeoutMinutes
        : 15;
    return {
      requirePeerVerification: Boolean(parsed.requirePeerVerification),
      inactivityTimeoutMinutes: timeout,
      saveLocalHistory:
        typeof parsed.saveLocalHistory === 'boolean' ? parsed.saveLocalHistory : true,
    };
  } catch {
    return DEFAULT_SECURITY_SETTINGS;
  }
}

export default function App() {
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('send');
  const [stagedFiles, setStagedFiles] = useState<QueuedFile[]>([]);
  const [stagedEmptyFolders, setStagedEmptyFolders] = useState<string[]>([]);
  const [transfers, setTransfers] = useState<TransferItem[]>([]);
  const [receivedFiles, setReceivedFiles] = useState<ReceivedFileItem[]>([]);
  const [receivedEmptyFolders, setReceivedEmptyFolders] = useState<string[]>([]);
  const [history, setHistory] = useState<TransferHistoryEntry[]>([]);
  const [queuePaused, setQueuePaused] = useState(false);
  const [queuedIds, setQueuedIds] = useState<string[]>([]);
  const [fallbackDevice] = useState<LocalDeviceProfile>(() => detectLocalDevice());

  // Phase 2 & 3 Real-Time State
  const [signalingStatus, setSignalingStatus] =
    useState<SignalingStatus>('connecting');
  const [localDevice, setLocalDevice] = useState<OnlineDevice | null>(null);
  const [onlineDevices, setOnlineDevices] = useState<OnlineDevice[]>([]);
  const [activeRoom, setActiveRoom] = useState<ActiveRoom | null>(null);
  const [qrPayload, setQrPayload] = useState<string | null>(null);
  const [iceConfig, setIceConfig] = useState<IceConfiguration | null>(null);
  const [incomingRequests, setIncomingRequests] = useState<
    IncomingPairingRequest[]
  >([]);
  const [pendingApprovalRoomId, setPendingApprovalRoomId] = useState<
    string | null
  >(null);
  const [diagnostics, setDiagnostics] =
    useState<WebRTCDiagnostics>(INITIAL_DIAGNOSTICS);
  const [peerVerification, setPeerVerification] =
    useState<PeerVerificationState>(INITIAL_VERIFICATION);
  const [securitySettings, setSecuritySettings] =
    useState<SecurityPrivacySettings>(getInitialSecuritySettings);
  const [chunkSizeBytes, setChunkSizeBytes] = useState<number>(16384);
  const [speedLimitBps, setSpeedLimitBps] = useState<number | null>(null);

  const [toasts, setToasts] = useState<ToastNotification[]>([]);
  const [supportTopic, setSupportTopic] = useState<SupportTopic | null>(null);

  const stagedFilesRef = useRef<QueuedFile[]>(stagedFiles);
  stagedFilesRef.current = stagedFiles;

  const transfersRef = useRef<TransferItem[]>(transfers);
  transfersRef.current = transfers;

  const receivedFilesRef = useRef<ReceivedFileItem[]>(receivedFiles);
  receivedFilesRef.current = receivedFiles;

  const activeRoomRef = useRef<ActiveRoom | null>(activeRoom);
  activeRoomRef.current = activeRoom;

  const localDeviceRef = useRef<OnlineDevice | null>(localDevice);
  localDeviceRef.current = localDevice;

  const iceConfigRef = useRef<IceConfiguration | null>(iceConfig);
  iceConfigRef.current = iceConfig;

  const pushToast = useCallback(
    (title: string, description?: string, variant: ToastVariant = 'info') => {
      const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { id, title, description, variant }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4500);
    },
    []
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const upsertTransfer = useCallback((updated: TransferItem) => {
    setTransfers((prev) => {
      const idx = prev.findIndex((t) => t.id === updated.id);
      if (idx === -1) {
        return [updated, ...prev];
      }
      const next = [...prev];
      // Preserve previewUrl if engine update omitted it
      next[idx] = {
        ...updated,
        previewUrl: updated.previewUrl ?? next[idx].previewUrl,
      };
      return next;
    });
  }, []);

  const addReceivedFile = useCallback((file: ReceivedFileItem) => {
    setReceivedFiles((prev) => [file, ...prev]);
    if (file.category === 'image') {
      setTransfers((prev) =>
        prev.map((tx) =>
          tx.id === file.id ? { ...tx, previewUrl: file.blobUrl } : tx
        )
      );
    }
  }, []);

  // Singleton WebRTC Transfer Engine ref
  const webrtcEngineRef = useRef<WebRTCFileTransferEngine | null>(null);
  if (!webrtcEngineRef.current) {
    webrtcEngineRef.current = new WebRTCFileTransferEngine({
      onDiagnosticsChange: (diag) => {
        setDiagnostics(diag);
        setChunkSizeBytes(diag.chunkSizeBytes);
      },
      onVerificationChange: (verification) => {
        setPeerVerification(verification);
      },
      onSecurityWarning: (title, message) => {
        pushToast(title, message, 'error');
      },
      onTransferUpsert: (item) => {
        upsertTransfer(item);
      },
      onReceivedFile: (file) => {
        addReceivedFile(file);
      },
      onEmptyFoldersReceived: (folders) => {
        setReceivedEmptyFolders((prev) => Array.from(new Set([...prev, ...folders])));
      },
      onHistoryRecorded: (entry) => {
        setHistory((prev) => [
          entry,
          ...prev.filter((h) => h.id !== entry.id),
        ].slice(0, 250));
      },
      onQueueStateChange: ({ queuePaused: nextPaused, queuedIds: nextIds }) => {
        setQueuePaused(nextPaused);
        setQueuedIds(nextIds);
      },
      onNotify: (title, description, variant) => {
        pushToast(title, description, variant);
      },
    });
  }

  // Load IndexedDB transfer history, apply security preferences & purge stale checkpoints on mount
  useEffect(() => {
    if (webrtcEngineRef.current) {
      setChunkSizeBytes(webrtcEngineRef.current.getChunkSizeBytes());
      setSpeedLimitBps(webrtcEngineRef.current.getSpeedLimitBps());
      webrtcEngineRef.current.updateSecuritySettings(securitySettings);
    }
    void transferStore.purgeStaleCheckpoints();
    void transferStore.getHistory().then((rows) => {
      setHistory(rows);
    });
  }, []);

  // Handle tab visibility changes to conserve resources on mobile/background tabs
  useEffect(() => {
    const onVisibility = () => {
      webrtcEngineRef.current?.handleVisibilityChange(document.hidden);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  // Sync Tailwind dark class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    window.localStorage.setItem('bf-transfer-theme', theme);
  }, [theme]);

  // Revoke any remaining object URLs & close WebRTC on unmount
  useEffect(() => {
    return () => {
      stagedFilesRef.current.forEach((item) => {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      });
      transfersRef.current.forEach((tx) => {
        if (tx.previewUrl) URL.revokeObjectURL(tx.previewUrl);
      });
      receivedFilesRef.current.forEach((item) => {
        URL.revokeObjectURL(item.blobUrl);
      });
      webrtcEngineRef.current?.closeConnection(false, false);
    };
  }, []);

  // Automatically establish RTCPeerConnection when a room has an authorized remote peer
  useEffect(() => {
    const engine = webrtcEngineRef.current;
    if (!engine) return;

    if (!activeRoom || !localDevice) {
      engine.closeConnection(false, false);
      return;
    }

    const remotePeer = activeRoom.members.find(
      (m) => m.deviceId !== localDevice.deviceId
    );
    if (!remotePeer) {
      engine.closeConnection(false, true);
      return;
    }

    const isHost = activeRoom.hostDeviceId === localDevice.deviceId;
    const effectiveIce: IceConfiguration = iceConfigRef.current ?? {
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
      turnConfigured: false,
      turnNote: 'STUN configured for direct traversal.',
    };

    void engine.ensurePeerConnection({
      roomId: activeRoom.roomId,
      localDeviceId: localDevice.deviceId,
      localDeviceName: localDevice.name,
      remoteDeviceId: remotePeer.deviceId,
      remoteDeviceName: remotePeer.name,
      isHost,
      iceConfig: effectiveIce,
    });
  }, [activeRoom, localDevice]);

  // Connect to Socket.IO Signaling Server on mount
  useEffect(() => {
    const socket = signalingClient.connect(fallbackDevice, {
      onConnect: () => {
        setSignalingStatus('connected');
      },
      onReconnecting: () => {
        setSignalingStatus('reconnecting');
      },
      onDisconnect: () => {
        setSignalingStatus('disconnected');
        setActiveRoom(null);
        setQrPayload(null);
        setPendingApprovalRoomId(null);
        setIncomingRequests([]);
        webrtcEngineRef.current?.closeConnection(false, false);
      },
      onDevicesUpdated: (devicesList) => {
        setOnlineDevices(devicesList);
        const currentId = localDeviceRef.current?.deviceId;
        if (currentId) {
          const refreshedSelf = devicesList.find((d) => d.deviceId === currentId);
          if (refreshedSelf) {
            setLocalDevice(refreshedSelf);
          }
        }
      },
      onRoomUpdated: (updatedRoom) => {
        setActiveRoom((prev) => {
          if (prev && prev.roomId === updatedRoom.roomId) {
            return {
              ...updatedRoom,
              pairingCode: updatedRoom.pairingCode ?? prev.pairingCode,
              pairingCodeExpiresAt:
                updatedRoom.pairingCodeExpiresAt ?? prev.pairingCodeExpiresAt,
              pairingCodeLocked:
                updatedRoom.pairingCodeLocked ?? prev.pairingCodeLocked,
              qrTokenExpiresAt:
                updatedRoom.qrTokenExpiresAt ?? prev.qrTokenExpiresAt,
            };
          }
          return updatedRoom;
        });
      },
      onRoomClosed: ({ roomId, reason }) => {
        if (activeRoomRef.current?.roomId === roomId) {
          setActiveRoom(null);
          setQrPayload(null);
          webrtcEngineRef.current?.closeConnection(false, false);
        }
        setPendingApprovalRoomId((prev) => (prev === roomId ? null : prev));
        setIncomingRequests((prev) => prev.filter((r) => r.roomId !== roomId));
        pushToast('Room closed', reason, 'warning');
      },
      onRoomExpired: ({ roomId, reason }) => {
        if (activeRoomRef.current?.roomId === roomId) {
          setActiveRoom(null);
          setQrPayload(null);
          webrtcEngineRef.current?.closeConnection(false, false);
        }
        setPendingApprovalRoomId((prev) => (prev === roomId ? null : prev));
        setIncomingRequests((prev) => prev.filter((r) => r.roomId !== roomId));
        pushToast('Room expired', reason, 'warning');
      },
      onRoomCodeStatus: ({ roomId, locked }) => {
        setActiveRoom((prev) =>
          prev && prev.roomId === roomId
            ? { ...prev, pairingCodeLocked: locked }
            : prev
        );
        if (locked) {
          pushToast(
            'Pairing code locked',
            'Too many incorrect attempts from a peer. Rotate the code to allow pairing again.',
            'error'
          );
        }
      },
      onQrRefreshed: ({ roomId, qrPayload: nextQr, qrTokenExpiresAt }) => {
        if (activeRoomRef.current?.roomId === roomId) {
          setQrPayload(nextQr);
          setActiveRoom((prev) =>
            prev && prev.roomId === roomId ? { ...prev, qrTokenExpiresAt } : prev
          );
        }
      },
      onSessionRevoked: ({ roomId, reason }) => {
        if (activeRoomRef.current?.roomId === roomId) {
          setActiveRoom(null);
          setQrPayload(null);
          webrtcEngineRef.current?.closeConnection(false, false);
        }
        setPendingApprovalRoomId((prev) => (prev === roomId ? null : prev));
        setIncomingRequests((prev) => prev.filter((r) => r.roomId !== roomId));
        pushToast('Session revoked', reason, 'warning');
      },
      onPairingRequest: (request) => {
        setIncomingRequests((prev) => {
          if (prev.some((r) => r.requestId === request.requestId)) return prev;
          return [...prev, request];
        });
        pushToast(
          'Connection request received',
          `${request.requester.name} wants to join room ${request.roomId}.`,
          'info'
        );
      },
      onPairingApproved: ({ room }) => {
        setPendingApprovalRoomId(null);
        setActiveRoom(room);
        setQrPayload(null);
        pushToast(
          'Pairing approved',
          `Connected to room ${room.roomId}. Negotiating WebRTC DataChannel...`,
          'success'
        );
      },
      onPairingRejected: ({ roomId, reason }) => {
        setPendingApprovalRoomId((prev) => (prev === roomId ? null : prev));
        pushToast('Connection declined', reason, 'warning');
      },
      onWebRTCSignal: (signal) => {
        void webrtcEngineRef.current?.handleIncomingSignal(signal);
      },
      onTurnBandwidthAlert: (alert) => {
        pushToast(
          'TURN bandwidth threshold reached',
          `Relayed volume ${formatBytes(alert.totalRelayBytes)} exceeded ${formatBytes(alert.thresholdBytes)}.`,
          'warning'
        );
      },
      onSignalingError: (message) => {
        pushToast('Signaling notice', message, 'warning');
      },
    });

    const handleRegistered = (ack: RegisterAck) => {
      if (ack?.ok) {
        setLocalDevice(ack.device);
        setIceConfig(ack.iceConfig);
        setOnlineDevices(ack.onlineDevices);
        if (ack.isReconnected) {
          pushToast(
            'Reconnected to signaling',
            `Session restored for ${ack.device.name}.`,
            'success'
          );
        }
      }
    };

    socket.on('device:registered', handleRegistered);

    return () => {
      socket.off('device:registered', handleRegistered);
      signalingClient.disconnect();
    };
  }, [fallbackDevice, pushToast]);

  const handleToggleTheme = () => {
    setTheme((prev) => {
      const next = prev === 'dark' ? 'light' : 'dark';
      pushToast(
        next === 'dark' ? 'Dark theme enabled' : 'Light theme enabled',
        undefined,
        'info'
      );
      return next;
    });
  };

  const handleNavigateWorkspace = (tab: WorkspaceTab) => {
    setActiveTab(tab);
    const el = document.querySelector('#workspace');
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleChangeChunkSize = useCallback((bytes: number) => {
    setChunkSizeBytes(bytes);
    webrtcEngineRef.current?.setChunkSizeBytes(bytes);
  }, []);

  const handleChangeSpeedLimit = useCallback((bps: number | null) => {
    setSpeedLimitBps(bps);
    webrtcEngineRef.current?.setSpeedLimitBps(bps);
  }, []);

  const handleAddFiles = useCallback(
    (incoming: QueuedFile[], emptyFolders: string[] = []) => {
      if (incoming.length === 0 && emptyFolders.length === 0) return;

      let addedCount = 0;
      let duplicateCount = 0;

      setStagedFiles((prev) => {
        const existingKeys = new Set(
          prev.map((p) => p.dedupeKey).filter(Boolean) as string[]
        );
        const accepted: QueuedFile[] = [];
        for (const item of incoming) {
          if (item.dedupeKey && existingKeys.has(item.dedupeKey)) {
            duplicateCount += 1;
            if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
            continue;
          }
          if (item.dedupeKey) existingKeys.add(item.dedupeKey);
          accepted.push(item);
        }
        addedCount = accepted.length;
        return [...prev, ...accepted];
      });

      if (emptyFolders.length > 0) {
        setStagedEmptyFolders((prev) =>
          Array.from(new Set([...prev, ...emptyFolders]))
        );
      }

      if (addedCount > 0 || emptyFolders.length > 0) {
        const folderNote =
          emptyFolders.length > 0
            ? ` and ${emptyFolders.length} empty ${emptyFolders.length === 1 ? 'folder' : 'folders'}`
            : '';
        const dupNote =
          duplicateCount > 0 ? ` (${duplicateCount} duplicate skipped)` : '';
        pushToast(
          `${addedCount} ${addedCount === 1 ? 'file' : 'files'}${folderNote} added`,
          `Ready in staging queue${dupNote}.`,
          'success'
        );
      } else if (duplicateCount > 0) {
        pushToast(
          'Already in queue',
          `${duplicateCount} duplicate ${duplicateCount === 1 ? 'file' : 'files'} skipped.`,
          'info'
        );
      }
    },
    [pushToast]
  );

  const handleMoveStagedFile = useCallback(
    (id: string, direction: 'up' | 'down') => {
      setStagedFiles((prev) => {
        const idx = prev.findIndex((f) => f.id === id);
        if (idx === -1) return prev;
        const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
        if (swapIdx < 0 || swapIdx >= prev.length) return prev;
        const next = [...prev];
        const [moved] = next.splice(idx, 1);
        next.splice(swapIdx, 0, moved);
        return next;
      });
    },
    []
  );

  const handleRemoveFile = useCallback(
    (id: string) => {
      setStagedFiles((prev) => {
        const target = prev.find((item) => item.id === id);
        if (target?.previewUrl) {
          URL.revokeObjectURL(target.previewUrl);
        }
        return prev.filter((item) => item.id !== id);
      });
      pushToast('File removed', undefined, 'info');
    },
    [pushToast]
  );

  const handleClearAllFiles = useCallback(() => {
    setStagedFiles((prev) => {
      prev.forEach((item) => {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      });
      return [];
    });
    setStagedEmptyFolders([]);
    pushToast('Selection cleared', 'All staged files and folders removed.', 'info');
  }, [pushToast]);

  const handleCreateRoom = useCallback(async () => {
    const res = await signalingClient.createRoom();
    if (!res.ok || !res.room) {
      pushToast(
        'Could not create room',
        res.message || 'Ensure signaling server is connected.',
        'error'
      );
      return null;
    }
    const createdRoom: ActiveRoom = {
      ...res.room,
      qrTokenExpiresAt: res.qrTokenExpiresAt ?? res.room.qrTokenExpiresAt,
    };
    setActiveRoom(createdRoom);
    setQrPayload(res.qrPayload ?? null);
    setPendingApprovalRoomId(null);
    pushToast(
      `Room ${createdRoom.roomId} created`,
      'Share the Room ID, single-use QR code, or 6-digit pairing code with a receiver.',
      'success'
    );
    return createdRoom;
  }, [pushToast]);

  const handleLeaveRoom = useCallback(async () => {
    webrtcEngineRef.current?.closeConnection(true, false);
    await signalingClient.leaveRoom();
    setActiveRoom(null);
    setQrPayload(null);
    setPendingApprovalRoomId(null);
    setIncomingRequests([]);
    pushToast('Left room', 'Your device returned to online standby.', 'info');
  }, [pushToast]);

  const handleRotatePairingCode = useCallback(async () => {
    const res = await signalingClient.rotatePairingCode();
    if (!res.ok || !res.room) {
      pushToast('Could not rotate pairing code', res.message, 'error');
      return;
    }
    setActiveRoom({
      ...res.room,
      qrTokenExpiresAt: res.qrTokenExpiresAt ?? res.room.qrTokenExpiresAt,
    });
    if (res.qrPayload) {
      setQrPayload(res.qrPayload);
    }
    pushToast(
      'New 6-digit pairing code issued',
      'Previous pairing codes are now invalidated.',
      'success'
    );
  }, [pushToast]);

  const handleRefreshQrToken = useCallback(async () => {
    const res = await signalingClient.refreshQrToken();
    if (!res.ok || !res.qrPayload) {
      pushToast('Could not refresh QR code', res.message, 'error');
      return;
    }
    setQrPayload(res.qrPayload);
    if (res.qrTokenExpiresAt) {
      setActiveRoom((prev) =>
        prev ? { ...prev, qrTokenExpiresAt: res.qrTokenExpiresAt } : prev
      );
    }
    pushToast(
      'Fresh single-use QR generated',
      'Any previous QR token has been invalidated.',
      'success'
    );
  }, [pushToast]);

  const handleVerifyPeer = useCallback(async () => {
    const verified = await webrtcEngineRef.current?.verifyAndTrustCurrentPeer();
    if (!verified) {
      pushToast(
        'Handshake not ready',
        'Wait for the ECDH session key exchange to complete before verifying.',
        'warning'
      );
    }
  }, [pushToast]);

  const handleRevokeSession = useCallback(async () => {
    await webrtcEngineRef.current?.revokeActiveSession(
      'Secure session manually revoked and keys wiped.'
    );
    setActiveRoom(null);
    setQrPayload(null);
    setPendingApprovalRoomId(null);
    setIncomingRequests([]);
  }, []);

  const handleUpdateSecuritySettings = useCallback(
    (patch: Partial<SecurityPrivacySettings>) => {
      setSecuritySettings((prev) => {
        const next = { ...prev, ...patch };
        try {
          window.localStorage.setItem(
            'bf-transfer-security-settings',
            JSON.stringify(next)
          );
        } catch {
          // Ignore storage quota errors
        }
        webrtcEngineRef.current?.updateSecuritySettings(next);
        return next;
      });
    },
    []
  );

  const handleResetIdentityAndTrust = useCallback(async () => {
    await webrtcEngineRef.current?.resetLocalIdentityAndTrust();
    setActiveRoom(null);
    setQrPayload(null);
    setPendingApprovalRoomId(null);
    setIncomingRequests([]);
    pushToast(
      'Device identity rotated',
      'Generated a fresh ECDSA identity key pair and cleared all trusted peer pins.',
      'info'
    );
  }, [pushToast]);

  const handleUpdateDeviceName = useCallback(
    async (newName: string) => {
      const res = await signalingClient.renameDevice(newName);
      if (!res.ok || !res.device) {
        pushToast('Invalid device name', res.message, 'warning');
        return;
      }
      setLocalDevice(res.device);
      pushToast('Device name updated', `Broadcast as "${res.device.name}".`, 'success');
    },
    [pushToast]
  );

  const handleRequestDirectPair = useCallback(
    async (targetDeviceId: string) => {
      const res = await signalingClient.requestDirectPair(targetDeviceId);
      if (!res.ok) {
        pushToast('Pairing request unavailable', res.message, 'warning');
        return;
      }
      if (res.roomId) {
        setPendingApprovalRoomId(res.roomId);
      }
      pushToast('Pairing request sent', res.message, 'info');
    },
    [pushToast]
  );

  const handleRespondToPairing = useCallback(
    async (requestId: string, decision: 'accepted' | 'rejected') => {
      setIncomingRequests((prev) => prev.filter((r) => r.requestId !== requestId));
      const res = await signalingClient.respondToPairing(requestId, decision);
      if (!res.ok) {
        pushToast('Could not complete pairing', res.message, 'error');
        return;
      }
      if (decision === 'accepted' && res.room) {
        setActiveRoom((prev) => ({
          ...res.room!,
          pairingCode: prev?.pairingCode,
          pairingCodeExpiresAt: prev?.pairingCodeExpiresAt,
          pairingCodeLocked: prev?.pairingCodeLocked,
          qrTokenExpiresAt: prev?.qrTokenExpiresAt,
        }));
        pushToast(
          'Peer accepted',
          'Negotiating WebRTC DataChannel & ECDH P-256 session keys...',
          'success'
        );
      } else {
        pushToast('Connection request declined', undefined, 'info');
      }
    },
    [pushToast]
  );

  const handleValidateRoom = useCallback(
    (payload: { roomId?: string; pairingCode?: string; qrRaw?: string }) =>
      signalingClient.validateRoom(payload),
    []
  );

  const handleRequestJoinRoom = useCallback(
    async (payload: {
      roomId: string;
      pairingCode?: string;
      qrToken?: string;
      method: 'code' | 'qr';
    }) => {
      const res = await signalingClient.requestJoinRoom(payload);
      if (res.ok && res.roomId) {
        setPendingApprovalRoomId(res.roomId);
      }
      return res;
    },
    []
  );

  const handleRetryIce = useCallback(() => {
    void webrtcEngineRef.current?.restartIce();
    pushToast('Retrying ICE connection', 'Renegotiating peer connection...', 'info');
  }, [pushToast]);

  const handleChangeIceTransportPolicy = useCallback(
    async (mode: IceTransportPolicyMode) => {
      await webrtcEngineRef.current?.setIceTransportPolicy(mode);
      pushToast(
        mode === 'relay'
          ? 'Diagnostic Relay-Only mode enabled'
          : 'Auto ICE mode restored',
        mode === 'relay'
          ? 'Forcing connection through configured TURN relay for testing.'
          : 'Direct P2P and STUN-assisted paths prioritized.',
        'info'
      );
    },
    [pushToast]
  );

  const handleToggleAdaptiveChunkMode = useCallback((enabled: boolean) => {
    webrtcEngineRef.current?.setAdaptiveChunkMode(enabled);
  }, []);

  const handlePrepareTransfer = useCallback(
    async (startImmediately = true) => {
      if (stagedFiles.length === 0 && stagedEmptyFolders.length === 0) {
        pushToast(
          'No files selected',
          'Add at least one file or folder before queuing a transfer.',
          'warning'
        );
        return;
      }

      let currentRoom = activeRoom;
      if (!currentRoom && signalingStatus === 'connected') {
        currentRoom = await handleCreateRoom();
      }

      const roomLabel = currentRoom?.roomId ?? 'Unassigned';
      const senderLabel = localDevice?.name ?? fallbackDevice.name;
      const pairedPeer = currentRoom?.members.find(
        (m) => m.deviceId !== localDevice?.deviceId
      );
      const receiverLabel = pairedPeer ? pairedPeer.name : 'Pending Peer Connection';

      const engine = webrtcEngineRef.current;
      if (engine) {
        if (!startImmediately) {
          engine.pauseQueue();
        } else if (engine.isQueuePaused()) {
          engine.startQueue();
        }

        const queued = engine.enqueueFiles({
          files: stagedFiles,
          emptyFolders: stagedEmptyFolders,
          roomId: roomLabel,
          senderName: senderLabel,
          receiverName: receiverLabel,
          startImmediately,
        });

        // Clear staged lists (previewUrls remain valid for TransferDashboard until removed)
        setStagedFiles([]);
        setStagedEmptyFolders([]);

        const channelOpen = engine.isDataChannelOpen();
        pushToast(
          !startImmediately
            ? `${queued.length} ${queued.length === 1 ? 'item' : 'items'} added (Paused)`
            : channelOpen
              ? `Sending ${queued.length} ${queued.length === 1 ? 'file' : 'files'}`
              : `${queued.length} ${queued.length === 1 ? 'file' : 'files'} queued`,
          !startImmediately
            ? 'Click Resume Queue in the Transfer Dashboard when ready to transmit.'
            : channelOpen
              ? `Streaming sequentially over WebRTC DataChannel to ${receiverLabel}.`
              : `Queued under room ${roomLabel}. Transfers begin automatically when the DataChannel opens.`,
          'success'
        );
      }

      const dashboardEl = document.querySelector('#dashboard');
      dashboardEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },
    [
      stagedFiles,
      stagedEmptyFolders,
      activeRoom,
      signalingStatus,
      handleCreateRoom,
      localDevice,
      fallbackDevice.name,
      pushToast,
    ]
  );

  const handleStartOrResumeQueue = useCallback(() => {
    webrtcEngineRef.current?.startQueue();
    pushToast('Queue resumed', 'Continuing queued peer-to-peer transfers.', 'info');
  }, [pushToast]);

  const handlePauseQueue = useCallback(() => {
    webrtcEngineRef.current?.pauseQueue();
    pushToast('Queue paused', 'Active and queued items are paused.', 'info');
  }, [pushToast]);

  const handleMoveQueuedItem = useCallback(
    (id: string, direction: 'up' | 'down') => {
      webrtcEngineRef.current?.moveQueuedItem(id, direction);
    },
    []
  );

  const handlePauseTransfer = useCallback(
    (id: string) => {
      if (webrtcEngineRef.current?.pauseTransfer(id)) {
        pushToast('Transfer paused', 'Paused cleanly at verified chunk boundary.', 'info');
      }
    },
    [pushToast]
  );

  const handleResumeTransfer = useCallback(
    (id: string) => {
      if (webrtcEngineRef.current?.resumeTransfer(id)) {
        pushToast('Transfer resumed', undefined, 'info');
      }
    },
    [pushToast]
  );

  const handleRetryTransfer = useCallback(
    (id: string) => {
      const retried = webrtcEngineRef.current?.retryTransfer(id);
      if (retried) {
        pushToast(
          'Retrying transfer',
          `Re-queued ${retried.relativePath || retried.fileName}.`,
          'info'
        );
      } else {
        pushToast(
          'Cannot retry item',
          'Original file handle is no longer available in this tab. Please re-select the file.',
          'warning'
        );
      }
    },
    [pushToast]
  );

  const handleCancelTransfer = useCallback(
    (id: string) => {
      const cancelledByEngine = webrtcEngineRef.current?.cancelTransfer(id);
      if (!cancelledByEngine) {
        setTransfers((prev) =>
          prev.map((tx) =>
            tx.id === id
              ? { ...tx, status: 'cancelled', currentSpeedBps: 0, etaSeconds: null }
              : tx
          )
        );
      }
      pushToast('Transfer cancelled', 'The transfer was cancelled.', 'warning');
    },
    [pushToast]
  );

  const handleCancelAllTransfers = useCallback(() => {
    webrtcEngineRef.current?.cancelAllTransfers();
    pushToast('All active transfers cancelled', undefined, 'warning');
  }, [pushToast]);

  const handleRemoveTransfer = useCallback((id: string) => {
    setTransfers((prev) => {
      const target = prev.find((tx) => tx.id === id);
      if (
        target?.previewUrl &&
        !receivedFilesRef.current.some((rf) => rf.blobUrl === target.previewUrl)
      ) {
        URL.revokeObjectURL(target.previewUrl);
      }
      return prev.filter((tx) => tx.id !== id);
    });
  }, []);

  const handleClearFinishedTransfers = useCallback(() => {
    setTransfers((prev) => {
      const remaining: TransferItem[] = [];
      for (const tx of prev) {
        const isFinished =
          tx.status === 'completed' ||
          tx.status === 'failed' ||
          tx.status === 'cancelled';
        if (isFinished) {
          if (
            tx.previewUrl &&
            !receivedFilesRef.current.some((rf) => rf.blobUrl === tx.previewUrl)
          ) {
            URL.revokeObjectURL(tx.previewUrl);
          }
        } else {
          remaining.push(tx);
        }
      }
      return remaining;
    });
    pushToast('Completed and cancelled items cleared', undefined, 'info');
  }, [pushToast]);

  const handleClearHistory = useCallback(() => {
    void transferStore.clearHistory();
    setHistory([]);
    pushToast('Local transfer history cleared', undefined, 'info');
  }, [pushToast]);

  const handleDownloadZip = useCallback(
    async (
      files: ReceivedFileItem[],
      archiveName: string,
      emptyDirs: string[] = []
    ) => {
      try {
        const entries = await Promise.all(
          files.map(async (f) => {
            const resolvedBlob: Blob = f.blob
              ? f.blob
              : await (await fetch(f.blobUrl)).blob();
            return {
              fileName: f.fileName,
              relativePath: f.relativePath,
              blob: resolvedBlob,
            };
          })
        );

        const built = await buildZipBlobFromEntries(
          entries,
          archiveName,
          emptyDirs
        );
        triggerBrowserDownload(built.blob, built.archiveName);
        pushToast(
          `ZIP archive ready (${built.fileCount} ${built.fileCount === 1 ? 'file' : 'files'})`,
          `Downloaded ${built.archiveName} preserving folder hierarchy.`,
          'success'
        );
      } catch (err) {
        pushToast(
          'ZIP packaging failed',
          err instanceof Error ? err.message : 'Unable to build ZIP archive.',
          'error'
        );
      }
    },
    [pushToast]
  );

  const handleFileDownloadTriggered = useCallback(
    (fileName: string) => {
      pushToast('Download started', `Saving ${fileName} to your device.`, 'success');
    },
    [pushToast]
  );

  const handleRemoveReceivedFile = useCallback((id: string) => {
    setReceivedFiles((prev) => {
      const target = prev.find((f) => f.id === id);
      if (target) {
        URL.revokeObjectURL(target.blobUrl);
        setTransfers((txs) =>
          txs.map((tx) =>
            tx.id === id ? { ...tx, previewUrl: undefined } : tx
          )
        );
      }
      return prev.filter((f) => f.id !== id);
    });
  }, []);

  const handleClearReceivedFiles = useCallback(() => {
    setReceivedFiles((prev) => {
      prev.forEach((f) => URL.revokeObjectURL(f.blobUrl));
      return [];
    });
    setReceivedEmptyFolders([]);
    setTransfers((txs) =>
      txs.map((tx) =>
        tx.direction === 'incoming' ? { ...tx, previewUrl: undefined } : tx
      )
    );
    pushToast('Released received file memory', undefined, 'info');
  }, [pushToast]);

  const handleCopyText = useCallback(
    async (label: string, value: string) => {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(value);
        }
        pushToast(`${label} copied`, value, 'success');
      } catch {
        pushToast(`Copy ${label}`, value, 'info');
      }
    },
    [pushToast]
  );

  const isChannelOpen = diagnostics.dataChannelState === 'open';

  return (
    <div className="min-h-screen flex flex-col bg-[#F7F5FC] text-slate-900 dark:bg-[#090714] dark:text-slate-100 transition-colors duration-200">
      <Navbar
        theme={theme}
        onToggleTheme={handleToggleTheme}
        onNavigateWorkspace={handleNavigateWorkspace}
      />

      <PairingRequestStack
        requests={incomingRequests}
        onRespond={handleRespondToPairing}
      />

      <main className="flex-1">
        <HeroSection
          onSelectFiles={handleAddFiles}
          onNavigateWorkspace={handleNavigateWorkspace}
        />

        {/* Workspace Section: Send Files & Receive Files */}
        <section
          id="workspace"
          className="py-12 sm:py-16 bg-[#F2EFFA]/80 dark:bg-[#0B0818]"
        >
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-8">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.14em] text-violet-700 dark:text-[#C49BFF] mb-2">
                  01. Transfer Workspace
                </p>
                <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-950 dark:text-white">
                  {activeTab === 'send' ? (
                    <>
                      Send <span className="bf-headline-accent">Files</span>
                    </>
                  ) : (
                    <>
                      Receive <span className="bf-headline-accent">Files</span>
                    </>
                  )}
                </h2>
              </div>

              {/* Segmented Workspace Switcher */}
              <div
                role="tablist"
                aria-label="Transfer mode"
                className="inline-flex items-center gap-1 rounded-full border border-violet-200/80 dark:border-white/12 bg-white/90 dark:bg-[#141026]/85 backdrop-blur-md p-1 self-start sm:self-auto"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'send'}
                  onClick={() => setActiveTab('send')}
                  className={`inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    activeTab === 'send'
                      ? 'bg-[#140F29] text-white dark:bg-white dark:text-[#0D0A1A]'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white'
                  }`}
                >
                  <Upload className="h-4 w-4" />
                  Send Files
                  {stagedFiles.length > 0 && (
                    <span className="font-mono text-xs tabular-nums opacity-90">
                      ({stagedFiles.length})
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'receive'}
                  onClick={() => setActiveTab('receive')}
                  className={`inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    activeTab === 'receive'
                      ? 'bg-[#140F29] text-white dark:bg-white dark:text-[#0D0A1A]'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white'
                  }`}
                >
                  <Download className="h-4 w-4" />
                  Receive Files
                  {receivedFiles.length > 0 && (
                    <span className="font-mono text-xs tabular-nums opacity-90">
                      ({receivedFiles.length})
                    </span>
                  )}
                </button>
              </div>
            </div>

            <div className="bf-glass-card rounded-2xl border border-violet-200/80 dark:border-white/12 p-5 sm:p-6 lg:p-8">
              {activeTab === 'send' ? (
                <SendFilesPanel
                  files={stagedFiles}
                  emptyFolders={stagedEmptyFolders}
                  roomCode={activeRoom?.roomId ?? null}
                  isChannelOpen={isChannelOpen}
                  peerVerification={peerVerification}
                  requirePeerVerification={securitySettings.requirePeerVerification}
                  chunkSizeBytes={chunkSizeBytes}
                  speedLimitBps={speedLimitBps}
                  onChangeChunkSize={handleChangeChunkSize}
                  onChangeSpeedLimit={handleChangeSpeedLimit}
                  onAddFiles={handleAddFiles}
                  onMoveStagedFile={handleMoveStagedFile}
                  onRemoveFile={handleRemoveFile}
                  onClearAll={handleClearAllFiles}
                  onPrepareTransfer={handlePrepareTransfer}
                />
              ) : (
                <ReceiveFilesPanel
                  localDevice={localDevice}
                  signalingStatus={signalingStatus}
                  activeRoom={activeRoom}
                  pendingApprovalRoomId={pendingApprovalRoomId}
                  diagnostics={diagnostics}
                  peerVerification={peerVerification}
                  receivedFiles={receivedFiles}
                  receivedEmptyFolders={receivedEmptyFolders}
                  onValidateRoom={handleValidateRoom}
                  onRequestJoinRoom={handleRequestJoinRoom}
                  onLeaveRoom={handleLeaveRoom}
                  onDownloadZip={handleDownloadZip}
                  onFileDownloadTriggered={handleFileDownloadTriggered}
                  onRemoveReceivedFile={handleRemoveReceivedFile}
                  onClearReceivedFiles={handleClearReceivedFiles}
                />
              )}
            </div>
          </div>
        </section>

        <DeviceConnectionSection
          localDevice={localDevice}
          fallbackDeviceName={fallbackDevice.name}
          fallbackDeviceType={fallbackDevice.type}
          signalingStatus={signalingStatus}
          onlineDevices={onlineDevices}
          activeRoom={activeRoom}
          qrPayload={qrPayload}
          iceConfig={iceConfig}
          diagnostics={diagnostics}
          peerVerification={peerVerification}
          onUpdateDeviceName={handleUpdateDeviceName}
          onCreateRoom={handleCreateRoom}
          onLeaveRoom={handleLeaveRoom}
          onRotatePairingCode={handleRotatePairingCode}
          onRefreshQrToken={handleRefreshQrToken}
          onVerifyPeer={handleVerifyPeer}
          onRevokeSession={handleRevokeSession}
          onRequestDirectPair={handleRequestDirectPair}
          onRetryIceConnection={handleRetryIce}
          onChangeIceTransportPolicy={handleChangeIceTransportPolicy}
          onToggleAdaptiveChunkMode={handleToggleAdaptiveChunkMode}
          onCopyText={handleCopyText}
        />

        <TransferDashboard
          transfers={transfers}
          queuePaused={queuePaused}
          queuedIds={queuedIds}
          history={history}
          onStartOrResumeQueue={handleStartOrResumeQueue}
          onPauseQueue={handlePauseQueue}
          onMoveQueuedItem={handleMoveQueuedItem}
          onPauseTransfer={handlePauseTransfer}
          onResumeTransfer={handleResumeTransfer}
          onRetryTransfer={handleRetryTransfer}
          onCancelTransfer={handleCancelTransfer}
          onCancelAllTransfers={handleCancelAllTransfers}
          onRemoveTransfer={handleRemoveTransfer}
          onClearFinished={handleClearFinishedTransfers}
          onClearHistory={handleClearHistory}
          onNavigateWorkspace={handleNavigateWorkspace}
        />

        <PrivacyAndAboutSection
          securitySettings={securitySettings}
          localIdentityFingerprint={peerVerification.localIdentityFingerprint}
          onUpdateSecuritySettings={handleUpdateSecuritySettings}
          onResetIdentityAndTrust={handleResetIdentityAndTrust}
        />
      </main>

      <Footer
        onNavigateWorkspace={handleNavigateWorkspace}
        onOpenSupportModal={setSupportTopic}
      />

      <SupportModal
        topic={supportTopic}
        onClose={() => setSupportTopic(null)}
      />

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
