import {
  ArmorSlot,
  CharacterAppearance,
  DimensionId,
  GameMode,
  ItemStack,
  RemotePlayerState,
  Season,
  WeatherType,
} from './types';

export interface RoomStatePayload {
  code: string;
  seed: number;
  mode: GameMode;
  peaceful: boolean;
  timeOfDay: number;
  day: number;
  season: Season;
  weather: WeatherType;
  tileDeltas: Record<string, number>;
  chests: Record<string, unknown>;
  furnaces: Record<string, unknown>;
  furnitureStates?: Record<string, number>;
  campfires?: Record<string, unknown>;
  peers: RemotePlayerState[];
}

export interface MultiplayerCallbacks {
  onJoined: (data: {
    roomCode: string;
    playerId: string;
    isHost: boolean;
    rejoined?: boolean;
    roomState: RoomStatePayload;
  }) => void;
  onError: (message: string) => void;
  onPeersSync: (peers: RemotePlayerState[]) => void;
  onTileSet: (data: {
    dim: DimensionId;
    x: number;
    y: number;
    block: number;
    chest?: unknown;
    furnace?: unknown;
    furnitureState?: number;
    campfire?: unknown;
  }) => void;
  onWorldMeta: (data: {
    timeOfDay?: number;
    day?: number;
    season?: Season;
    weather?: WeatherType;
    peaceful?: boolean;
    mode?: GameMode;
  }) => void;
  onHostPromoted: () => void;
  onReconnecting?: (reconnecting: boolean) => void;
  onLeft: () => void;
}

const MAX_RECONNECT_ATTEMPTS = 6;

export class MultiplayerClient {
  private ws: WebSocket | null = null;
  private callbacks: MultiplayerCallbacks;
  roomCode: string | null = null;
  playerId: string | null = null;
  isHost = false;
  reconnecting = false;
  playerName = 'Người chơi';
  private lastStateSent = 0;
  private manualLeave = false;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private pendingTileQueue: unknown[] = [];

  constructor(callbacks: MultiplayerCallbacks) {
    this.callbacks = callbacks;
  }

  private getWsUrl(): string {
    if (typeof window === 'undefined') return 'ws://localhost:3000/ws';
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const envUrl = (import.meta as any)?.env?.VITE_WS_URL;
    if (envUrl) return envUrl;
    if (typeof window !== "undefined" && (window.location.hostname === "localhost" || window.location.protocol === "capacitor:")) return "wss://mc2d-ws-server.onrender.com/ws";
    return `${proto}//${window.location.host}/ws`;
  }

  private startKeepalive() {
    this.stopKeepalive();
    this.pingTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'ping' }));
      }
    }, 15_000);
  }

  private stopKeepalive() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private flushPendingTiles() {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    while (this.pendingTileQueue.length > 0) {
      const payload = this.pendingTileQueue.shift();
      this.ws.send(JSON.stringify(payload));
    }
  }

  private scheduleReconnect() {
    if (this.manualLeave || !this.roomCode) return;
    if (this.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
      this.reconnecting = false;
      this.callbacks.onReconnecting?.(false);
      this.roomCode = null;
      this.playerId = null;
      this.isHost = false;
      this.pendingTileQueue = [];
      this.callbacks.onError('Mất kết nối phòng chơi. Vui lòng tham gia lại!');
      this.callbacks.onLeft();
      return;
    }

    this.reconnecting = true;
    this.callbacks.onReconnecting?.(true);
    const delayMs = Math.min(8000, 700 * Math.pow(1.6, this.reconnectAttempts));
    this.reconnectAttempts += 1;
    this.clearReconnectTimer();
    this.reconnectTimer = setTimeout(async () => {
      if (this.manualLeave || !this.roomCode) return;
      try {
        await this.ensureSocket();
        this.sendRaw({
          type: 'rejoin_room',
          roomCode: this.roomCode,
          playerId: this.playerId,
          name: this.playerName,
        });
      } catch {
        this.scheduleReconnect();
      }
    }, delayMs);
  }

  private ensureSocket(): Promise<WebSocket> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return Promise.resolve(this.ws);
    }
    return new Promise((resolve, reject) => {
      try {
        const ws = new WebSocket(this.getWsUrl());
        this.ws = ws;
        let settled = false;

        ws.addEventListener('open', () => {
          settled = true;
          this.startKeepalive();
          resolve(ws);
        });

        ws.addEventListener('error', () => {
          if (!settled) {
            settled = true;
            reject(new Error('Không thể kết nối máy chủ phòng chơi.'));
          }
        });

        ws.addEventListener('message', (ev) => {
          let msg: Record<string, unknown>;
          try {
            msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
          } catch {
            return;
          }
          const type = String(msg.type || '');
          if (type === 'pong') return;
          if (type === 'room_joined') {
            this.roomCode = String(msg.roomCode || '');
            this.playerId = String(msg.playerId || '');
            this.isHost = Boolean(msg.isHost);
            this.reconnectAttempts = 0;
            this.reconnecting = false;
            this.callbacks.onReconnecting?.(false);
            this.flushPendingTiles();
            this.callbacks.onJoined({
              roomCode: this.roomCode,
              playerId: this.playerId,
              isHost: this.isHost,
              rejoined: Boolean(msg.rejoined),
              roomState: msg.roomState as RoomStatePayload,
            });
          } else if (type === 'room_error') {
            if (this.reconnecting) {
              this.reconnecting = false;
              this.callbacks.onReconnecting?.(false);
              this.roomCode = null;
              this.playerId = null;
              this.isHost = false;
              this.pendingTileQueue = [];
              this.callbacks.onLeft();
            }
            this.callbacks.onError(String(msg.message || 'Lỗi phòng chơi.'));
          } else if (type === 'peers_sync') {
            const peers = Array.isArray(msg.peers) ? (msg.peers as RemotePlayerState[]) : [];
            this.callbacks.onPeersSync(peers);
          } else if (type === 'peer_left') {
            // peers_sync arrives right after; handled via peers_sync
          } else if (type === 'tile_set') {
            this.callbacks.onTileSet({
              dim: msg.dim === 'nether' ? 'nether' : 'overworld',
              x: Number(msg.x),
              y: Number(msg.y),
              block: Number(msg.block),
              chest: msg.chest,
              furnace: msg.furnace,
              furnitureState: typeof msg.furnitureState === 'number' ? msg.furnitureState : undefined,
              campfire: msg.campfire,
            });
          } else if (type === 'world_meta') {
            this.callbacks.onWorldMeta(
              msg as {
                timeOfDay?: number;
                day?: number;
                season?: Season;
                weather?: WeatherType;
                peaceful?: boolean;
                mode?: GameMode;
              }
            );
          } else if (type === 'host_promoted') {
            this.isHost = true;
            this.callbacks.onHostPromoted();
          } else if (type === 'room_left') {
            this.roomCode = null;
            this.playerId = null;
            this.isHost = false;
            this.reconnecting = false;
            this.callbacks.onReconnecting?.(false);
            this.pendingTileQueue = [];
            this.callbacks.onLeft();
          }
        });

        ws.addEventListener('close', () => {
          this.stopKeepalive();
          if (this.ws === ws) {
            this.ws = null;
            if (!this.manualLeave && this.roomCode) {
              this.scheduleReconnect();
            }
          }
        });
      } catch (err) {
        reject(err);
      }
    });
  }

  private sendRaw(payload: unknown, queueIfOffline = false): boolean {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
      return true;
    }
    if (queueIfOffline && this.roomCode && this.pendingTileQueue.length < 300) {
      this.pendingTileQueue.push(payload);
    }
    return false;
  }

  async createRoom(opts: {
    name: string;
    mode: GameMode;
    seed?: number;
    peaceful?: boolean;
    timeOfDay?: number;
    day?: number;
    season?: Season;
    weather?: WeatherType;
  }): Promise<void> {
    this.manualLeave = false;
    this.reconnectAttempts = 0;
    this.clearReconnectTimer();
    this.playerName = opts.name.trim().slice(0, 18) || 'Chủ phòng';
    try {
      await this.ensureSocket();
      this.sendRaw({ type: 'create_room', ...opts, name: this.playerName });
    } catch {
      this.callbacks.onError('Không kết nối được tới máy chủ phòng chơi.');
    }
  }

  async joinRoom(roomCode: string, name: string): Promise<void> {
    this.manualLeave = false;
    this.reconnectAttempts = 0;
    this.clearReconnectTimer();
    this.playerName = name.trim().slice(0, 18) || 'Người chơi';
    const cleanCode = roomCode.trim().toUpperCase();
    if (!cleanCode) {
      this.callbacks.onError('Vui lòng nhập mã phòng!');
      return;
    }
    try {
      await this.ensureSocket();
      this.sendRaw({ type: 'join_room', roomCode: cleanCode, name: this.playerName });
    } catch {
      this.callbacks.onError('Không kết nối được tới máy chủ phòng chơi.');
    }
  }

  leaveRoom() {
    this.manualLeave = true;
    this.clearReconnectTimer();
    this.reconnecting = false;
    this.callbacks.onReconnecting?.(false);
    this.pendingTileQueue = [];
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.sendRaw({ type: 'leave_room' });
    }
    this.roomCode = null;
    this.playerId = null;
    this.isHost = false;
    this.callbacks.onLeft();
  }

  sendPlayerState(state: {
    x: number;
    y: number;
    vx: number;
    vy: number;
    facing: 1 | -1;
    dimension: DimensionId;
    hp: number;
    maxHp: number;
    walkCycle: number;
    swingTimer: number;
    crawling: boolean;
    sleeping: boolean;
    inWater: boolean;
    heldItemId: string | null;
    armor: Record<ArmorSlot, ItemStack | null>;
    appearance?: CharacterAppearance;
  }) {
    if (!this.roomCode) return;
    const now = performance.now();
    if (now - this.lastStateSent < 55) return;
    this.lastStateSent = now;
    this.sendRaw({
      type: 'player_state',
      state: { ...state, name: this.playerName },
    });
  }

  sendTileUpdate(data: {
    dim: DimensionId;
    x: number;
    y: number;
    block: number;
    chest?: unknown;
    furnace?: unknown;
    furnitureState?: number;
    campfire?: unknown;
  }) {
    if (!this.roomCode) return;
    this.sendRaw(
      {
        type: 'tile_set',
        ...data,
      },
      true
    );
  }

  sendWorldMeta(data: {
    timeOfDay: number;
    day: number;
    season: Season;
    weather: WeatherType;
    peaceful: boolean;
    mode: GameMode;
  }) {
    if (!this.roomCode || !this.isHost) return;
    this.sendRaw({
      type: 'world_meta',
      ...data,
    });
  }

  destroy() {
    this.manualLeave = true;
    this.clearReconnectTimer();
    this.stopKeepalive();
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore close failure
      }
      this.ws = null;
    }
    this.roomCode = null;
  }
}
