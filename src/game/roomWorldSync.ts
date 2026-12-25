export interface RoomWorldSyncState {
  seed?: number;
  mode?: string;
  peaceful?: boolean;
  day?: number;
  season?: string;
  weather?: string;
  timeOfDay?: number;
  tileDeltas?: Record<string, unknown>;
  chests?: Record<string, unknown>;
  furnaces?: Record<string, unknown>;
  furnitureStates?: Record<string, unknown>;
  campfires?: Record<string, unknown>;
  spawn?: { x: number; y: number };
}

export interface WorldSyncAdapters {
  getCurrentSeed: () => number | null;
  destroyLocalWorld: () => void;
  regenerateWorldFromSeed: (seed: number, roomState: RoomWorldSyncState) => void;
  applyTileDeltas: (deltas: Record<string, unknown>) => void;
  applyContainerStates: (states: {
    chests: Record<string, unknown>;
    furnaces: Record<string, unknown>;
    furnitureStates: Record<string, unknown>;
    campfires: Record<string, unknown>;
  }) => void;
  syncEnvironment: (env: { day: number; season: string; weather: string }) => void;
  movePlayerToSharedSpawn: (roomState: RoomWorldSyncState) => void;
}

export function applyRoomWorldSync(
  roomState: RoomWorldSyncState | undefined,
  isHost: boolean,
  adapters: WorldSyncAdapters
): void {
  if (!roomState) return;

  const targetSeed = Number(roomState.seed);
  const currentSeed = adapters.getCurrentSeed();
  const hasValidSeed = Number.isFinite(targetSeed) && targetSeed > 0;

  if (hasValidSeed && (currentSeed !== targetSeed || !isHost)) {
    adapters.destroyLocalWorld();
    adapters.regenerateWorldFromSeed(Math.floor(targetSeed), roomState);
  }

  adapters.applyTileDeltas(roomState.tileDeltas ?? {});
  adapters.applyContainerStates({
    chests: roomState.chests ?? {},
    furnaces: roomState.furnaces ?? {},
    furnitureStates: roomState.furnitureStates ?? {},
    campfires: roomState.campfires ?? {},
  });
  adapters.syncEnvironment({
    day: Number.isFinite(Number(roomState.day)) ? Number(roomState.day) : 1,
    season: roomState.season || 'spring',
    weather: roomState.weather || 'clear',
  });

  if (!isHost) {
    adapters.movePlayerToSharedSpawn(roomState);
  }
}
