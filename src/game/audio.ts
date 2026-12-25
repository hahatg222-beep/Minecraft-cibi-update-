import {
  idbDeleteCustomDisc,
  idbDeletePlaylistDisc,
  idbLoadAllCustomDiscs,
  idbLoadAllPlaylistDiscs,
  idbSaveCustomDisc,
  idbSavePlaylistDisc,
} from './saveStorage';

/**
 * Audio system combining:
 * - Procedural Web Audio API environmental/ambient audio (rain, wind, thunder, cave hum/drips/pebbles,
 *   water/lava flow, gentle splashes) + player hurt SFX.
 * - 8 switchable music discs selectable in Settings, with automatic advance to the next disc
 *   and optional local MP3 file overrides saved in IndexedDB.
 */

export type SynthDiscMode =
  | 'subwoofer_lullaby'
  | 'moog_city'
  | 'haggstrom'
  | 'minecraft'
  | 'mice_on_venus'
  | 'sweden'
  | 'miniworld2018'
  | 'moog_city_2'
  | 'my_love_music'
  | 'disc_13'
  | 'disc_cat'
  | 'disc_blocks'
  | 'disc_chirp'
  | 'disc_far'
  | 'disc_mall'
  | 'disc_mellohi'
  | 'disc_stal'
  | 'disc_strad'
  | 'disc_ward'
  | 'disc_11'
  | 'disc_wait'
  | 'disc_pigstep'
  | 'disc_otherside'
  | 'disc_relic';

export interface MusicDiscInfo {
  id: string;
  title: string;
  artist: string;
  url: string;
  color: string;
  synthMode?: SynthDiscMode;
  synthDurationSec?: number;
  isCustom?: boolean;
  fileName?: string;
}

export interface MusicPlayerState {
  enabled: boolean;
  playing: boolean;
  discIndex: number;
  volume: number; // 0..1
  autoNext: boolean;
}

export const MUSIC_DISCS: readonly MusicDiscInfo[] = [
  { id: 'subwoofer_lullaby', title: '03. Subwoofer Lullaby', artist: 'C418', url: '/assets/aistudio/03._Subwoofer_Lullaby_4b4c0449.mp3', color: '#60a5fa' },
  { id: 'moog_city', title: '06. Moog City', artist: 'C418', url: '/assets/aistudio/06._Moog_City_48043307.mp3', color: '#fbbf24' },
  { id: 'haggstrom', title: '07. Haggstrom', artist: 'C418', url: '/assets/aistudio/07._Haggstrom_7b439ee4.mp3', color: '#34d399' },
  { id: 'minecraft', title: '08. Minecraft', artist: 'C418', url: '/assets/aistudio/08._Minecraft_79a6d571.mp3', color: '#4ade80' },
  { id: 'mice_on_venus', title: '11. Mice on Venus', artist: 'C418', url: '/assets/aistudio/11._Mice_on_Venus_8d8e611e.mp3', color: '#a78bfa' },
  { id: 'sweden', title: '18. Sweden', artist: 'C418', url: '/assets/aistudio/18._Sweden_f5b9e13e.mp3', color: '#38bdf8' },
  { id: 'miniworld2018', title: 'Mini World 2018', artist: 'Mini World OST', url: '/assets/aistudio/miniworld2018_86616d32.mp3', color: '#f472b6' },
  { id: 'moog_city_2', title: 'Moog City 2', artist: 'C418', url: '/assets/aistudio/moogcity2_760ff7b4.mp3', color: '#fb923c' },
  { id: 'my_love_music', title: 'My Love Music', artist: 'Bonus Disc', url: '/assets/aistudio/MyLoveMusic_74b6701d.mp3', color: '#fb7185' },
];

export function getNextMusicDiscIndex(currentIndex: number, total = MUSIC_DISCS.length): number {
  if (total <= 0) return 0;
  return (((Math.floor(currentIndex) + 1) % total) + total) % total;
}

export function getPrevMusicDiscIndex(currentIndex: number, total = MUSIC_DISCS.length): number {
  if (total <= 0) return 0;
  return (((Math.floor(currentIndex) - 1) % total) + total) % total;
}

const MUSIC_SETTINGS_KEY = 'khoi_the_gioi_music_v1';
const DELETED_DEFAULT_DISCS_KEY = 'khoi_the_gioi_deleted_discs_v2';
const CUSTOM_DISC_COLORS = ['#38bdf8', '#a78bfa', '#f472b6', '#34d399', '#fbbf24', '#fb7185', '#60a5fa', '#2dd4bf'];

class AmbientAudio {
  muted = false;
  userActivated = false;
  private ctx: AudioContext | null = null;
  private noiseBuf: AudioBuffer | null = null;

  // Dynamic music player state (built-in + unlimited user custom discs)
  private musicEl: HTMLAudioElement | null = null;
  private musicEnabled = true;
  private musicPlaying = false;
  private discIndex = 0;
  private musicVolume = 0.55;
  private autoNext = true;
  private musicListeners = new Set<(state: MusicPlayerState) => void>();
  private synthTimer: ReturnType<typeof setInterval> | null = null;
  private synthStep = 0;
  private customDiscUrls = new Map<number, string>();
  private customDiscNames = new Map<number, string>();
  private playlistDiscs: MusicDiscInfo[] = [];
  private deletedDefaultIds = new Set<string>();

  constructor() {
    this.loadDeletedDefaults();
    this.loadMusicPrefs();
    void this.restoreCustomDiscs();
    if (typeof window !== 'undefined') {
      const unlock = () => {
        this.userActivated = true;
        if (this.ctx && this.ctx.state === 'suspended') {
          this.ctx.resume().catch(() => {});
        }
        window.removeEventListener('pointerdown', unlock);
        window.removeEventListener('keydown', unlock);
        window.removeEventListener('touchstart', unlock);
      };
      window.addEventListener('pointerdown', unlock, { passive: true });
      window.addEventListener('keydown', unlock, { passive: true });
      window.addEventListener('touchstart', unlock, { passive: true });
    }
  }

  private loadMusicPrefs() {
    if (typeof window === 'undefined') return;
    try {
      const raw = window.localStorage.getItem(MUSIC_SETTINGS_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<{
        enabled: boolean;
        discIndex: number;
        volume: number;
        autoNext: boolean;
      }>;
      if (typeof parsed.enabled === 'boolean') this.musicEnabled = parsed.enabled;
      if (typeof parsed.autoNext === 'boolean') this.autoNext = parsed.autoNext;
      if (typeof parsed.volume === 'number' && Number.isFinite(parsed.volume)) {
        this.musicVolume = Math.max(0, Math.min(1, parsed.volume));
      }
      if (typeof parsed.discIndex === 'number' && Number.isFinite(parsed.discIndex)) {
        this.discIndex = MUSIC_DISCS.length > 0
          ? Math.max(0, Math.min(MUSIC_DISCS.length - 1, Math.floor(parsed.discIndex)))
          : Math.max(0, Math.floor(parsed.discIndex));
      }
    } catch {
      // ignore storage errors
    }
  }

  private saveMusicPrefs() {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(
        MUSIC_SETTINGS_KEY,
        JSON.stringify({
          enabled: this.musicEnabled,
          discIndex: this.discIndex,
          volume: this.musicVolume,
          autoNext: this.autoNext,
        })
      );
    } catch {
      // ignore storage errors
    }
  }

  private emitMusicChange() {
    const snap = this.getMusicState();
    for (const cb of this.musicListeners) {
      try {
        cb(snap);
      } catch {
        // ignore listener failure
      }
    }
  }

  onMusicChange(cb: (state: MusicPlayerState) => void): () => void {
    this.musicListeners.add(cb);
    return () => {
      this.musicListeners.delete(cb);
    };
  }

  getMusicState(): MusicPlayerState {
    return {
      enabled: this.musicEnabled,
      playing: this.musicPlaying,
      discIndex: this.discIndex,
      volume: this.musicVolume,
      autoNext: this.autoNext,
    };
  }

  private loadDeletedDefaults() {
    if (typeof window === 'undefined') return;
    try {
      const raw = window.localStorage.getItem(DELETED_DEFAULT_DISCS_KEY);
      if (!raw) return;
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        this.deletedDefaultIds = new Set(arr.filter((v): v is string => typeof v === 'string'));
      }
    } catch {
      // ignore storage errors
    }
  }

  private saveDeletedDefaults() {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(
        DELETED_DEFAULT_DISCS_KEY,
        JSON.stringify(Array.from(this.deletedDefaultIds))
      );
    } catch {
      // ignore storage errors
    }
  }

  getDeletedDefaultCount(): number {
    return this.deletedDefaultIds.size;
  }

  getActivePlaylist(): MusicDiscInfo[] {
    const defaults = MUSIC_DISCS.filter((d) => !this.deletedDefaultIds.has(d.id));
    return [...defaults, ...this.playlistDiscs];
  }

  private async restoreCustomDiscs() {
    if (typeof window === 'undefined' || typeof URL === 'undefined') return;
    const rows = await idbLoadAllCustomDiscs();
    for (const row of rows) {
      try {
        const blob = new Blob([row.data], { type: row.mimeType || 'audio/mpeg' });
        const url = URL.createObjectURL(blob);
        this.customDiscUrls.set(row.discIndex, url);
        this.customDiscNames.set(row.discIndex, row.name);
      } catch {
        // ignore broken blob
      }
    }
    const extraRows = await idbLoadAllPlaylistDiscs();
    const restored: MusicDiscInfo[] = [];
    for (const row of extraRows) {
      try {
        const blob = new Blob([row.data], { type: row.mimeType || 'audio/mpeg' });
        const url = URL.createObjectURL(blob);
        restored.push({
          id: row.id,
          title: row.title,
          artist: row.artist,
          color: row.color,
          url,
          isCustom: true,
          fileName: row.name,
        });
      } catch {
        // ignore broken blob
      }
    }
    this.playlistDiscs = restored;
    const list = this.getActivePlaylist();
    if (list.length > 0 && this.discIndex >= list.length) {
      this.discIndex = 0;
    }
    this.emitMusicChange();
  }

  getCustomDiscName(discIndex: number): string | null {
    const list = this.getActivePlaylist();
    const disc = list[discIndex];
    if (!disc) return null;
    if (disc.isCustom) return disc.fileName ?? disc.title;
    const defaultIdx = MUSIC_DISCS.findIndex((d) => d.id === disc.id);
    if (defaultIdx >= 0) return this.customDiscNames.get(defaultIdx) ?? null;
    return null;
  }

  async addCustomDiscFiles(files: FileList | File[]): Promise<number> {
    const arr = Array.from(files);
    let added = 0;
    let firstNewIdx = -1;
    for (let i = 0; i < arr.length; i++) {
      const file = arr[i];
      if (!file) continue;
      const buf = await file.arrayBuffer();
      const id = `custom_${Date.now()}_${Math.random().toString(36).slice(2, 8)}_${i}`;
      const cleanTitle = file.name.replace(/\.[^/.]+$/, '').replace(/[_-]+/g, ' ').trim() || `Nhạc ${this.playlistDiscs.length + 1}`;
      const color = CUSTOM_DISC_COLORS[(this.playlistDiscs.length + i) % CUSTOM_DISC_COLORS.length];
      await idbSavePlaylistDisc({
        id,
        title: cleanTitle,
        artist: 'MP3 của bạn',
        color,
        name: file.name,
        mimeType: file.type || 'audio/mpeg',
        data: buf,
        createdAt: Date.now() + i,
      });
      const blob = new Blob([buf], { type: file.type || 'audio/mpeg' });
      const url = URL.createObjectURL(blob);
      this.playlistDiscs.push({
        id,
        title: cleanTitle,
        artist: 'MP3 của bạn',
        color,
        url,
        isCustom: true,
        fileName: file.name,
      });
      if (firstNewIdx === -1) {
        firstNewIdx = this.getActivePlaylist().length - 1;
      }
      added++;
    }
    if (added > 0 && firstNewIdx >= 0) {
      this.playMusicDisc(firstNewIdx, this.userActivated);
    } else {
      this.emitMusicChange();
    }
    return added;
  }

  async deleteDiscById(id: string): Promise<void> {
    const prevList = this.getActivePlaylist();
    const removeIdx = prevList.findIndex((d) => d.id === id);
    if (removeIdx < 0) return;

    const target = prevList[removeIdx];
    const wasPlaying = this.musicPlaying && this.discIndex === removeIdx;

    if (target.isCustom) {
      const idx = this.playlistDiscs.findIndex((d) => d.id === id);
      if (idx >= 0) {
        const oldUrl = this.playlistDiscs[idx].url;
        if (oldUrl.startsWith('blob:')) URL.revokeObjectURL(oldUrl);
        this.playlistDiscs.splice(idx, 1);
      }
      await idbDeletePlaylistDisc(id);
    } else {
      this.deletedDefaultIds.add(id);
      this.saveDeletedDefaults();
    }

    const nextList = this.getActivePlaylist();
    if (nextList.length === 0) {
      this.stopSynthMusic();
      if (this.musicEl) this.musicEl.pause();
      this.musicPlaying = false;
      this.discIndex = 0;
      this.saveMusicPrefs();
      this.emitMusicChange();
      return;
    }

    if (this.discIndex >= nextList.length) {
      this.discIndex = nextList.length - 1;
    } else if (removeIdx < this.discIndex) {
      this.discIndex = Math.max(0, this.discIndex - 1);
    }
    this.saveMusicPrefs();
    if (wasPlaying) {
      this.playMusicDisc(this.discIndex, true);
    } else {
      this.emitMusicChange();
    }
  }

  restoreDefaultDiscs() {
    this.deletedDefaultIds.clear();
    this.saveDeletedDefaults();
    this.emitMusicChange();
  }

  async setCustomDiscFile(discIndex: number, file: File): Promise<void> {
    const list = this.getActivePlaylist();
    const target = list[discIndex];
    const defaultIdx = target && !target.isCustom ? MUSIC_DISCS.findIndex((d) => d.id === target.id) : -1;
    if (defaultIdx < 0) {
      await this.addCustomDiscFiles([file]);
      return;
    }
    const buf = await file.arrayBuffer();
    await idbSaveCustomDisc({
      discIndex: defaultIdx,
      name: file.name,
      mimeType: file.type || 'audio/mpeg',
      data: buf,
    });
    const oldUrl = this.customDiscUrls.get(defaultIdx);
    if (oldUrl) URL.revokeObjectURL(oldUrl);
    const url = URL.createObjectURL(new Blob([buf], { type: file.type || 'audio/mpeg' }));
    this.customDiscUrls.set(defaultIdx, url);
    this.customDiscNames.set(defaultIdx, file.name);
    this.playMusicDisc(discIndex, true);
  }

  async clearCustomDiscFile(discIndex: number): Promise<void> {
    const list = this.getActivePlaylist();
    const target = list[discIndex];
    if (!target) return;
    if (target.isCustom) {
      await this.deleteDiscById(target.id);
      return;
    }
    const defaultIdx = MUSIC_DISCS.findIndex((d) => d.id === target.id);
    if (defaultIdx < 0) return;
    const oldUrl = this.customDiscUrls.get(defaultIdx);
    if (oldUrl) URL.revokeObjectURL(oldUrl);
    this.customDiscUrls.delete(defaultIdx);
    this.customDiscNames.delete(defaultIdx);
    await idbDeleteCustomDisc(defaultIdx);
    if (this.discIndex === discIndex && this.musicPlaying) {
      this.playMusicDisc(discIndex, true);
    } else {
      this.emitMusicChange();
    }
  }

  private stopSynthMusic() {
    if (this.synthTimer) {
      clearInterval(this.synthTimer);
      this.synthTimer = null;
    }
  }

  private playSynthNote(freq: number, duration: number, gain: number, type: OscillatorType, attack = 0.03) {
    const ctx = this.ensureCtx();
    if (!ctx || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(Math.max(0.0005, gain), now + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.04);
  }

  private startSynthMusic(mode: SynthDiscMode, maxSeconds: number) {
    this.stopSynthMusic();
    this.synthStep = 0;

    const presets: Record<SynthDiscMode, { stepMs: number; chords: number[][]; lead: number[]; wave: OscillatorType }> = {
      subwoofer_lullaby: {
        stepMs: 620,
        chords: [
          [130.81, 196.0, 246.94, 293.66],
          [146.83, 220.0, 261.63, 329.63],
          [110.0, 164.81, 220.0, 246.94],
          [174.61, 220.0, 261.63, 329.63],
        ],
        lead: [392.0, 329.63, 293.66, 246.94, 261.63, 329.63, 392.0, 440.0],
        wave: 'sine',
      },
      moog_city: {
        stepMs: 460,
        chords: [
          [164.81, 246.94, 329.63, 392.0],
          [130.81, 196.0, 246.94, 329.63],
          [146.83, 220.0, 293.66, 369.99],
          [123.47, 185.0, 246.94, 293.66],
        ],
        lead: [493.88, 587.33, 659.25, 587.33, 493.88, 440.0, 392.0, 493.88],
        wave: 'triangle',
      },
      haggstrom: {
        stepMs: 560,
        chords: [
          [174.61, 261.63, 329.63, 392.0],
          [146.83, 220.0, 261.63, 349.23],
          [130.81, 196.0, 246.94, 329.63],
          [196.0, 246.94, 293.66, 392.0],
        ],
        lead: [523.25, 587.33, 659.25, 523.25, 440.0, 523.25, 392.0, 440.0],
        wave: 'sine',
      },
      minecraft: {
        stepMs: 680,
        chords: [
          [130.81, 196.0, 261.63, 329.63],
          [110.0, 164.81, 220.0, 261.63],
          [174.61, 220.0, 261.63, 349.23],
          [196.0, 246.94, 293.66, 392.0],
        ],
        lead: [523.25, 392.0, 329.63, 261.63, 293.66, 329.63, 392.0, 523.25],
        wave: 'sine',
      },
      sweden: {
        stepMs: 720,
        chords: [
          [146.83, 220.0, 293.66, 369.99],
          [196.0, 246.94, 293.66, 392.0],
          [164.81, 220.0, 246.94, 329.63],
          [110.0, 164.81, 220.0, 293.66],
        ],
        lead: [587.33, 493.88, 440.0, 369.99, 440.0, 493.88, 587.33, 659.25],
        wave: 'sine',
      },
      mice_on_venus: {
        stepMs: 640,
        chords: [
          [110.0, 164.81, 220.0, 261.63],
          [174.61, 220.0, 261.63, 349.23],
          [130.81, 196.0, 261.63, 329.63],
          [146.83, 220.0, 293.66, 349.23],
        ],
        lead: [440.0, 523.25, 587.33, 523.25, 440.0, 392.0, 329.63, 392.0],
        wave: 'sine',
      },
      moog_city_2: {
        stepMs: 420,
        chords: [
          [130.81, 196.0, 246.94, 329.63],
          [110.0, 164.81, 220.0, 261.63],
          [174.61, 220.0, 261.63, 349.23],
          [146.83, 220.0, 293.66, 392.0],
        ],
        lead: [523.25, 659.25, 783.99, 659.25, 587.33, 523.25, 440.0, 523.25],
        wave: 'triangle',
      },
      my_love_music: {
        stepMs: 520,
        chords: [
          [146.83, 220.0, 293.66, 349.23],
          [116.54, 174.61, 233.08, 293.66],
          [130.81, 196.0, 261.63, 329.63],
          [110.0, 164.81, 220.0, 277.18],
        ],
        lead: [587.33, 659.25, 698.46, 587.33, 523.25, 587.33, 440.0, 392.0],
        wave: 'sine',
      },
      miniworld2018: {
        stepMs: 490,
        chords: [
          [196.0, 246.94, 293.66, 392.0],
          [164.81, 196.0, 246.94, 329.63],
          [130.81, 164.81, 196.0, 261.63],
          [146.83, 185.0, 220.0, 293.66],
        ],
        lead: [587.33, 659.25, 783.99, 659.25, 587.33, 493.88, 523.25, 587.33],
        wave: 'triangle',
      },
      disc_13: {
        stepMs: 780,
        chords: [
          [110.0, 130.81, 164.81, 207.65],
          [103.83, 130.81, 155.56, 196.0],
          [98.0, 123.47, 146.83, 185.0],
          [110.0, 138.59, 164.81, 220.0],
        ],
        lead: [329.63, 311.13, 293.66, 261.63, 246.94, 277.18, 261.63, 220.0],
        wave: 'sine',
      },
      disc_cat: {
        stepMs: 410,
        chords: [
          [146.83, 220.0, 261.63, 329.63],
          [174.61, 220.0, 261.63, 349.23],
          [130.81, 196.0, 246.94, 329.63],
          [196.0, 246.94, 293.66, 392.0],
        ],
        lead: [523.25, 587.33, 659.25, 783.99, 659.25, 523.25, 587.33, 440.0],
        wave: 'triangle',
      },
      disc_blocks: {
        stepMs: 440,
        chords: [
          [130.81, 196.0, 261.63, 329.63],
          [146.83, 220.0, 293.66, 349.23],
          [164.81, 246.94, 329.63, 392.0],
          [174.61, 220.0, 261.63, 349.23],
        ],
        lead: [659.25, 523.25, 587.33, 659.25, 783.99, 659.25, 523.25, 493.88],
        wave: 'triangle',
      },
      disc_chirp: {
        stepMs: 480,
        chords: [
          [174.61, 220.0, 261.63, 329.63],
          [196.0, 246.94, 293.66, 392.0],
          [164.81, 196.0, 246.94, 329.63],
          [146.83, 220.0, 261.63, 349.23],
        ],
        lead: [698.46, 659.25, 587.33, 523.25, 587.33, 659.25, 698.46, 783.99],
        wave: 'sine',
      },
      disc_far: {
        stepMs: 560,
        chords: [
          [130.81, 196.0, 246.94, 329.63],
          [174.61, 220.0, 261.63, 349.23],
          [110.0, 164.81, 220.0, 261.63],
          [196.0, 246.94, 293.66, 392.0],
        ],
        lead: [440.0, 523.25, 659.25, 587.33, 523.25, 440.0, 392.0, 523.25],
        wave: 'sine',
      },
      disc_mall: {
        stepMs: 540,
        chords: [
          [164.81, 246.94, 329.63, 392.0],
          [146.83, 220.0, 261.63, 349.23],
          [130.81, 196.0, 246.94, 329.63],
          [123.47, 196.0, 246.94, 293.66],
        ],
        lead: [523.25, 493.88, 440.0, 392.0, 440.0, 493.88, 523.25, 587.33],
        wave: 'sine',
      },
      disc_mellohi: {
        stepMs: 470,
        chords: [
          [116.54, 174.61, 233.08, 293.66],
          [130.81, 196.0, 233.08, 311.13],
          [146.83, 207.65, 261.63, 349.23],
          [110.0, 164.81, 220.0, 277.18],
        ],
        lead: [466.16, 523.25, 587.33, 622.25, 587.33, 523.25, 466.16, 440.0],
        wave: 'triangle',
      },
      disc_stal: {
        stepMs: 430,
        chords: [
          [110.0, 164.81, 196.0, 261.63],
          [146.83, 220.0, 261.63, 329.63],
          [130.81, 196.0, 246.94, 293.66],
          [123.47, 185.0, 220.0, 293.66],
        ],
        lead: [392.0, 440.0, 523.25, 493.88, 440.0, 392.0, 329.63, 392.0],
        wave: 'triangle',
      },
      disc_strad: {
        stepMs: 500,
        chords: [
          [146.83, 220.0, 261.63, 329.63],
          [196.0, 246.94, 293.66, 369.99],
          [130.81, 196.0, 246.94, 329.63],
          [164.81, 220.0, 261.63, 329.63],
        ],
        lead: [659.25, 587.33, 523.25, 493.88, 523.25, 587.33, 659.25, 783.99],
        wave: 'sine',
      },
      disc_ward: {
        stepMs: 590,
        chords: [
          [123.47, 185.0, 246.94, 293.66],
          [130.81, 196.0, 246.94, 329.63],
          [146.83, 220.0, 293.66, 349.23],
          [110.0, 164.81, 220.0, 261.63],
        ],
        lead: [493.88, 440.0, 392.0, 440.0, 523.25, 493.88, 440.0, 369.99],
        wave: 'sine',
      },
      disc_11: {
        stepMs: 740,
        chords: [
          [98.0, 130.81, 155.56, 196.0],
          [92.5, 123.47, 146.83, 185.0],
          [103.83, 138.59, 164.81, 207.65],
          [98.0, 123.47, 146.83, 185.0],
        ],
        lead: [261.63, 246.94, 233.08, 220.0, 246.94, 207.65, 220.0, 196.0],
        wave: 'triangle',
      },
      disc_wait: {
        stepMs: 460,
        chords: [
          [130.81, 196.0, 261.63, 329.63],
          [164.81, 246.94, 329.63, 392.0],
          [174.61, 220.0, 261.63, 349.23],
          [196.0, 246.94, 293.66, 392.0],
        ],
        lead: [523.25, 659.25, 783.99, 659.25, 698.46, 659.25, 587.33, 523.25],
        wave: 'sine',
      },
      disc_pigstep: {
        stepMs: 360,
        chords: [
          [130.81, 155.56, 196.0, 233.08],
          [116.54, 146.83, 174.61, 207.65],
          [103.83, 130.81, 155.56, 196.0],
          [146.83, 174.61, 220.0, 261.63],
        ],
        lead: [311.13, 392.0, 466.16, 392.0, 349.23, 311.13, 261.63, 349.23],
        wave: 'triangle',
      },
      disc_otherside: {
        stepMs: 440,
        chords: [
          [164.81, 246.94, 329.63, 392.0],
          [130.81, 196.0, 246.94, 329.63],
          [196.0, 246.94, 293.66, 392.0],
          [146.83, 220.0, 261.63, 349.23],
        ],
        lead: [659.25, 587.33, 523.25, 587.33, 659.25, 783.99, 659.25, 523.25],
        wave: 'triangle',
      },
      disc_relic: {
        stepMs: 480,
        chords: [
          [146.83, 220.0, 293.66, 349.23],
          [130.81, 196.0, 261.63, 329.63],
          [174.61, 220.0, 261.63, 349.23],
          [196.0, 246.94, 293.66, 392.0],
        ],
        lead: [587.33, 523.25, 440.0, 523.25, 587.33, 698.46, 659.25, 587.33],
        wave: 'sine',
      },
    };

    const preset = presets[mode];
    const maxSteps = Math.max(24, Math.floor((maxSeconds * 1000) / preset.stepMs));

    const tick = () => {
      if (!this.musicEnabled || this.muted) {
        this.stopSynthMusic();
        this.musicPlaying = false;
        this.emitMusicChange();
        return;
      }
      if (this.synthStep >= maxSteps) {
        this.stopSynthMusic();
        if (this.autoNext) {
          const total = this.getActivePlaylist().length;
          if (total > 0) this.playMusicDisc(getNextMusicDiscIndex(this.discIndex, total), true);
        } else {
          this.musicPlaying = false;
          this.emitMusicChange();
        }
        return;
      }
      const vol = this.musicVolume * 0.22;
      const bar = Math.floor(this.synthStep / 4) % 4;
      const beat = this.synthStep % 4;
      const chord = preset.chords[bar];
      if (beat === 0) {
        this.playSynthNote(chord[0], 2.1, vol * 0.72, 'triangle', 0.16);
        this.playSynthNote(chord[1], 1.9, vol * 0.52, 'sine', 0.14);
        this.playSynthNote(chord[2], 1.9, vol * 0.42, 'sine', 0.14);
      }
      if (beat % 2 === 1 || mode === 'moog_city' || mode === 'moog_city_2') {
        const leadFreq = preset.lead[(this.synthStep + bar) % preset.lead.length];
        this.playSynthNote(leadFreq, 1.05, vol * 0.44, preset.wave, 0.03);
      }
      this.synthStep += 1;
    };

    this.musicPlaying = true;
    this.emitMusicChange();
    tick();
    this.synthTimer = setInterval(tick, preset.stepMs);
  }

  private ensureMusicElement(): HTMLAudioElement | null {
    if (typeof window === 'undefined' || typeof Audio === 'undefined') return null;
    if (!this.musicEl) {
      const el = new Audio();
      el.preload = 'metadata';
      el.volume = this.muted ? 0 : this.musicVolume;
      el.addEventListener('play', () => {
        this.musicPlaying = true;
        this.emitMusicChange();
      });
      el.addEventListener('pause', () => {
        if (!this.synthTimer) {
          this.musicPlaying = false;
          this.emitMusicChange();
        }
      });
      el.addEventListener('ended', () => {
        if (!this.musicEnabled) {
          this.musicPlaying = false;
          this.emitMusicChange();
          return;
        }
        if (this.autoNext) {
          const total = this.getActivePlaylist().length;
          if (total > 0) {
            const nextIdx = getNextMusicDiscIndex(this.discIndex, total);
            this.playMusicDisc(nextIdx, true);
          } else {
            this.musicPlaying = false;
            this.emitMusicChange();
          }
        } else {
          this.musicPlaying = false;
          this.emitMusicChange();
        }
      });
      el.addEventListener('error', () => {
        if (!this.synthTimer) {
          this.musicPlaying = false;
          this.emitMusicChange();
        }
      });
      this.musicEl = el;
    }
    return this.musicEl;
  }

  playMusicDisc(index: number, forcePlay = true) {
    const list = this.getActivePlaylist();
    if (list.length === 0) {
      this.stopSynthMusic();
      if (this.musicEl) this.musicEl.pause();
      this.musicPlaying = false;
      this.discIndex = 0;
      this.emitMusicChange();
      return;
    }
    const safeIdx = ((Math.floor(index) % list.length) + list.length) % list.length;
    const disc = list[safeIdx];
    const changed = this.discIndex !== safeIdx;
    this.discIndex = safeIdx;
    if (forcePlay) this.musicEnabled = true;
    this.saveMusicPrefs();
    this.stopSynthMusic();

    const defaultIdx = !disc.isCustom ? MUSIC_DISCS.findIndex((d) => d.id === disc.id) : -1;
    const customUrl = defaultIdx >= 0 ? this.customDiscUrls.get(defaultIdx) : undefined;
    const el = this.ensureMusicElement();

    if (disc.synthMode && !customUrl) {
      if (el && !el.paused) el.pause();
      if (forcePlay && this.musicEnabled && !this.muted) {
        this.startSynthMusic(disc.synthMode, disc.synthDurationSec ?? 120);
      } else {
        this.musicPlaying = false;
        this.emitMusicChange();
      }
      return;
    }

    if (!el) {
      this.emitMusicChange();
      return;
    }
    const targetSrc = customUrl || disc.url;
    const currentAttr = el.getAttribute('src') ?? '';
    if (currentAttr !== targetSrc || changed) {
      el.src = targetSrc;
      el.currentTime = 0;
    }
    el.volume = this.muted ? 0 : this.musicVolume;

    if (forcePlay && this.musicEnabled && !this.muted) {
      el.play()
        .then(() => {
          this.musicPlaying = true;
          this.emitMusicChange();
        })
        .catch(() => {
          this.musicPlaying = false;
          this.emitMusicChange();
        });
    } else {
      this.emitMusicChange();
    }
  }

  toggleMusicPlay() {
    this.userActivated = true;
    const el = this.musicEl;
    if (this.musicPlaying && (this.synthTimer || (el && !el.paused))) {
      this.musicEnabled = false;
      this.stopSynthMusic();
      if (el) el.pause();
      this.musicPlaying = false;
      this.saveMusicPrefs();
      this.emitMusicChange();
    } else {
      this.musicEnabled = true;
      this.saveMusicPrefs();
      this.playMusicDisc(this.discIndex, true);
    }
  }

  nextMusicDisc() {
    this.userActivated = true;
    const total = this.getActivePlaylist().length;
    if (total > 0) this.playMusicDisc(getNextMusicDiscIndex(this.discIndex, total), true);
  }

  prevMusicDisc() {
    this.userActivated = true;
    const total = this.getActivePlaylist().length;
    if (total > 0) this.playMusicDisc(getPrevMusicDiscIndex(this.discIndex, total), true);
  }

  setMusicVolume(volume: number) {
    this.musicVolume = Math.max(0, Math.min(1, volume));
    if (this.musicEl) {
      this.musicEl.volume = this.muted ? 0 : this.musicVolume;
    }
    this.saveMusicPrefs();
    this.emitMusicChange();
  }

  setMusicAutoNext(autoNext: boolean) {
    this.autoNext = Boolean(autoNext);
    this.saveMusicPrefs();
    this.emitMusicChange();
  }

  setMusicEnabled(enabled: boolean) {
    this.musicEnabled = Boolean(enabled);
    this.saveMusicPrefs();
    const el = this.musicEl;
    if (!this.musicEnabled) {
      this.stopSynthMusic();
      if (el) el.pause();
      this.musicPlaying = false;
      this.emitMusicChange();
    } else {
      this.playMusicDisc(this.discIndex, true);
    }
  }

  private ensureCtx(): AudioContext | null {
    if (this.muted || typeof window === 'undefined') return null;
    if (!this.userActivated && !this.ctx) return null;
    if (!this.ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      try {
        this.ctx = new AC();
      } catch {
        return null;
      }
    }
    if (this.ctx.state === 'suspended' && this.userActivated) {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private getNoiseBuffer(ctx: AudioContext): AudioBuffer {
    if (!this.noiseBuf) {
      const len = ctx.sampleRate * 2;
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      this.noiseBuf = buf;
    }
    return this.noiseBuf;
  }

  private playFilteredNoise(opts: {
    duration: number;
    gain: number;
    type: BiquadFilterType;
    freq: number;
    q?: number;
    pan?: number;
    attack?: number;
  }) {
    const ctx = this.ensureCtx();
    if (!ctx || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.getNoiseBuffer(ctx);
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = opts.type;
    filter.frequency.setValueAtTime(opts.freq, now);
    if (opts.q !== undefined) filter.Q.setValueAtTime(opts.q, now);

    const g = ctx.createGain();
    const atk = opts.attack ?? Math.min(0.08, opts.duration * 0.25);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(Math.max(0.0005, opts.gain), now + atk);
    g.gain.exponentialRampToValueAtTime(0.0001, now + opts.duration);

    src.connect(filter);
    if (typeof ctx.createStereoPanner === 'function' && opts.pan) {
      const panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(Math.max(-1, Math.min(1, opts.pan)), now);
      filter.connect(g);
      g.connect(panner);
      panner.connect(ctx.destination);
    } else {
      filter.connect(g);
      g.connect(ctx.destination);
    }
    src.start(now, Math.random() * 1.1);
    src.stop(now + opts.duration + 0.04);
  }

  private playTone(opts: {
    freqStart: number;
    freqEnd?: number;
    duration: number;
    gain: number;
    type?: OscillatorType;
    pan?: number;
  }) {
    const ctx = this.ensureCtx();
    if (!ctx || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = opts.type ?? 'sine';
    osc.frequency.setValueAtTime(opts.freqStart, now);
    if (opts.freqEnd !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(30, opts.freqEnd), now + opts.duration);
    }
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(opts.gain, now + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, now + opts.duration);

    osc.connect(g);
    if (typeof ctx.createStereoPanner === 'function' && opts.pan) {
      const panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(Math.max(-1, Math.min(1, opts.pan)), now);
      g.connect(panner);
      panner.connect(ctx.destination);
    } else {
      g.connect(ctx.destination);
    }
    osc.start(now);
    osc.stop(now + opts.duration + 0.03);
  }

  private playPannedEnvelope(
    opts: {
      freqStart: number;
      freqEnd?: number;
      duration: number;
      gain: number;
      type?: OscillatorType;
      pan?: number;
      delay?: number;
      filterType?: BiquadFilterType;
      filterFreq?: number;
      filterQ?: number;
      attack?: number;
      vibratoHz?: number;
      vibratoDepth?: number;
    }
  ) {
    const ctx = this.ensureCtx();
    if (!ctx || ctx.state !== 'running') return;
    const now = ctx.currentTime + (opts.delay ?? 0);
    const osc = ctx.createOscillator();
    osc.type = opts.type ?? 'triangle';
    osc.frequency.setValueAtTime(Math.max(25, opts.freqStart), now);
    if (opts.freqEnd !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(25, opts.freqEnd), now + opts.duration);
    }

    let lfo: OscillatorNode | null = null;
    if (opts.vibratoHz && opts.vibratoDepth) {
      lfo = ctx.createOscillator();
      const lfoGain = ctx.createGain();
      lfo.frequency.setValueAtTime(opts.vibratoHz, now);
      lfoGain.gain.setValueAtTime(opts.vibratoDepth, now);
      lfo.connect(lfoGain);
      lfoGain.connect(osc.frequency);
      lfo.start(now);
      lfo.stop(now + opts.duration + 0.04);
    }

    const g = ctx.createGain();
    const atk = opts.attack ?? Math.min(0.014, opts.duration * 0.2);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(Math.max(0.0005, opts.gain), now + atk);
    g.gain.exponentialRampToValueAtTime(0.0001, now + opts.duration);

    let tail: AudioNode = g;
    if (opts.filterType && opts.filterFreq) {
      const f = ctx.createBiquadFilter();
      f.type = opts.filterType;
      f.frequency.setValueAtTime(opts.filterFreq, now);
      if (opts.filterQ !== undefined) f.Q.setValueAtTime(opts.filterQ, now);
      osc.connect(f);
      f.connect(g);
    } else {
      osc.connect(g);
    }

    if (typeof ctx.createStereoPanner === 'function' && opts.pan) {
      const panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(Math.max(-1, Math.min(1, opts.pan)), now);
      tail.connect(panner);
      panner.connect(ctx.destination);
    } else {
      tail.connect(ctx.destination);
    }

    osc.start(now);
    osc.stop(now + opts.duration + 0.04);
  }

  private playFilteredNoiseDelayed(opts: {
    duration: number;
    gain: number;
    type: BiquadFilterType;
    freq: number;
    q?: number;
    pan?: number;
    attack?: number;
    delay?: number;
  }) {
    const ctx = this.ensureCtx();
    if (!ctx || ctx.state !== 'running') return;
    const now = ctx.currentTime + (opts.delay ?? 0);
    const src = ctx.createBufferSource();
    src.buffer = this.getNoiseBuffer(ctx);
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = opts.type;
    filter.frequency.setValueAtTime(opts.freq, now);
    if (opts.q !== undefined) filter.Q.setValueAtTime(opts.q, now);

    const g = ctx.createGain();
    const atk = opts.attack ?? Math.min(0.025, opts.duration * 0.25);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(Math.max(0.0005, opts.gain), now + atk);
    g.gain.exponentialRampToValueAtTime(0.0001, now + opts.duration);

    src.connect(filter);
    if (typeof ctx.createStereoPanner === 'function' && opts.pan) {
      const panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(Math.max(-1, Math.min(1, opts.pan)), now);
      filter.connect(g);
      g.connect(panner);
      panner.connect(ctx.destination);
    } else {
      filter.connect(g);
      g.connect(ctx.destination);
    }
    src.start(now, Math.random() * 1.1);
    src.stop(now + opts.duration + 0.04);
  }

  private jitter(base = 1, spread = 0.08): number {
    return base * (1 + (Math.random() * 2 - 1) * spread);
  }

  setListener(_x: number, _y: number) {}
  preloadSfx() {}

  playIntro() {
    this.userActivated = true;
    this.ensureCtx();
    if (this.musicEnabled && !this.musicPlaying) {
      this.playMusicDisc(this.discIndex, true);
    }
  }

  playBackgroundMusic(_isNight = false, _isWinter = false, force = false) {
    if (!this.userActivated || !this.musicEnabled || this.muted) return;
    if (force || !this.musicPlaying) {
      this.playMusicDisc(this.discIndex, true);
    }
  }

  playAmbientChord(_isNight = false) {}

  stopCurrentMusic() {
    if (this.musicEl) {
      this.musicEl.pause();
    }
    this.musicPlaying = false;
    this.emitMusicChange();
  }

  // === MINECRAFT-AUTHENTIC MOVEMENT, BLOCK & ANIMAL SOUNDS ===
  footstep(material = 'grass', pan = 0, volume = 1) {
    const v = Math.max(0, Math.min(1.5, volume));
    if (v <= 0.01) return;
    const j = this.jitter(1, 0.08);
    switch (material) {
      case 'wood':
        this.playPannedEnvelope({ freqStart: 215 * j, freqEnd: 110 * j, duration: 0.065, gain: 0.062 * v, type: 'triangle', pan });
        this.playPannedEnvelope({ freqStart: 145 * j, freqEnd: 85 * j, duration: 0.05, gain: 0.045 * v, type: 'sine', delay: 0.01, pan });
        this.playFilteredNoiseDelayed({ duration: 0.045, gain: 0.038 * v, type: 'bandpass', freq: 820 * j, q: 1.6, attack: 0.004, pan });
        break;
      case 'stone':
      case 'metal':
        this.playPannedEnvelope({ freqStart: 320 * j, freqEnd: 165 * j, duration: 0.05, gain: 0.052 * v, type: 'triangle', pan });
        this.playFilteredNoiseDelayed({ duration: 0.035, gain: 0.045 * v, type: 'highpass', freq: (material === 'metal' ? 2600 : 2100) * j, attack: 0.003, pan });
        this.playFilteredNoiseDelayed({ duration: 0.045, gain: 0.035 * v, type: 'bandpass', freq: 1550 * j, q: 2.0, delay: 0.015, attack: 0.004, pan });
        break;
      case 'sand':
      case 'snow':
        this.playFilteredNoiseDelayed({ duration: 0.08, gain: 0.052 * v, type: 'bandpass', freq: (material === 'snow' ? 2450 : 1650) * j, q: 1.2, attack: 0.006, pan });
        this.playFilteredNoiseDelayed({ duration: 0.055, gain: 0.032 * v, type: 'bandpass', freq: (material === 'snow' ? 1850 : 920) * j, q: 1.0, delay: 0.02, attack: 0.006, pan });
        break;
      case 'wool':
        this.playFilteredNoiseDelayed({ duration: 0.055, gain: 0.032 * v, type: 'lowpass', freq: 420 * j, attack: 0.008, pan });
        break;
      case 'leaves':
        this.playFilteredNoiseDelayed({ duration: 0.075, gain: 0.05 * v, type: 'bandpass', freq: 1480 * j, q: 0.9, attack: 0.005, pan });
        this.playFilteredNoiseDelayed({ duration: 0.045, gain: 0.032 * v, type: 'bandpass', freq: 2100 * j, q: 1.1, delay: 0.018, attack: 0.005, pan });
        break;
      case 'dirt':
        this.playPannedEnvelope({ freqStart: 125 * j, freqEnd: 68 * j, duration: 0.055, gain: 0.046 * v, type: 'sine', pan });
        this.playFilteredNoiseDelayed({ duration: 0.065, gain: 0.045 * v, type: 'bandpass', freq: 780 * j, q: 1.1, attack: 0.005, pan });
        break;
      case 'grass':
      default:
        this.playPannedEnvelope({ freqStart: 135 * j, freqEnd: 72 * j, duration: 0.052, gain: 0.042 * v, type: 'sine', pan });
        this.playFilteredNoiseDelayed({ duration: 0.065, gain: 0.048 * v, type: 'bandpass', freq: 1380 * j, q: 1.0, attack: 0.004, pan });
        this.playFilteredNoiseDelayed({ duration: 0.045, gain: 0.034 * v, type: 'bandpass', freq: 1950 * j, q: 1.2, delay: 0.016, attack: 0.004, pan });
        break;
    }
  }

  land(material = 'grass', hard = false) {
    const mult = hard ? 1.6 : 1.0;
    const j = this.jitter(1, 0.07);
    this.playPannedEnvelope({ freqStart: 115 * j, freqEnd: 45 * j, duration: hard ? 0.15 : 0.09, gain: 0.072 * mult, type: 'sine' });
    this.footstep(material);
    if (hard) {
      this.playFilteredNoiseDelayed({ duration: 0.12, gain: 0.068, type: 'lowpass', freq: 940 * j, attack: 0.004 });
    }
  }

  jump() {
    const j = this.jitter(1, 0.06);
    this.playPannedEnvelope({ freqStart: 160 * j, freqEnd: 245 * j, duration: 0.075, gain: 0.045, type: 'sine', attack: 0.005 });
    this.playFilteredNoiseDelayed({ duration: 0.06, gain: 0.028, type: 'bandpass', freq: 1020 * j, q: 1.1, attack: 0.005 });
  }

  mineHit(material = 'stone', pan = 0, volume = 1) {
    const v = Math.max(0.12, Math.min(1, volume));
    const j = this.jitter(1, 0.09);
    switch (material) {
      case 'wood':
        // Minecraft authentic axe/hand wood impact thud & grain splinter
        this.playPannedEnvelope({ freqStart: 280 * j, freqEnd: 120 * j, duration: 0.07, gain: 0.072 * v, type: 'triangle', pan });
        this.playFilteredNoiseDelayed({ duration: 0.045, gain: 0.044 * v, type: 'bandpass', freq: 960 * j, q: 1.8, pan, attack: 0.003 });
        break;
      case 'metal':
      case 'stone':
        // Minecraft authentic crisp pickaxe-on-stone tick and brittle crack
        this.playPannedEnvelope({ freqStart: (material === 'metal' ? 740 : 420) * j, freqEnd: 210 * j, duration: 0.055, gain: 0.065 * v, type: 'triangle', pan });
        this.playFilteredNoiseDelayed({ duration: 0.038, gain: 0.055 * v, type: 'highpass', freq: (material === 'metal' ? 2800 : 2400) * j, pan, attack: 0.003 });
        this.playFilteredNoiseDelayed({ duration: 0.05, gain: 0.045 * v, type: 'bandpass', freq: 1680 * j, q: 2.2, pan, attack: 0.004 });
        break;
      case 'glass':
        this.playPannedEnvelope({ freqStart: 1550 * j, freqEnd: 1050 * j, duration: 0.05, gain: 0.048 * v, type: 'sine', pan });
        this.playFilteredNoiseDelayed({ duration: 0.04, gain: 0.045 * v, type: 'highpass', freq: 3600 * j, pan, attack: 0.003 });
        break;
      case 'sand':
      case 'snow':
      case 'leaves':
        this.playFilteredNoiseDelayed({ duration: 0.075, gain: 0.052 * v, type: 'bandpass', freq: (material === 'snow' ? 2300 : material === 'sand' ? 1700 : 1520) * j, q: 1.1, pan, attack: 0.005 });
        break;
      case 'dirt':
      case 'grass':
      default:
        // Minecraft authentic soft organic shovel / hand dig crunch
        this.playPannedEnvelope({ freqStart: 150 * j, freqEnd: 75 * j, duration: 0.06, gain: 0.052 * v, type: 'sine', pan });
        this.playFilteredNoiseDelayed({ duration: 0.065, gain: 0.052 * v, type: 'bandpass', freq: (material === 'grass' ? 1320 : 820) * j, q: 1.1, pan, attack: 0.004 });
        break;
    }
  }

  blockBreak(material = 'stone', pan = 0, volume = 1) {
    const v = Math.max(0.18, Math.min(1, volume));
    const j = this.jitter(1, 0.08);
    if (material === 'glass') {
      // Minecraft authentic glittering glass shatter
      this.playPannedEnvelope({ freqStart: 2600 * j, freqEnd: 1200 * j, duration: 0.15, gain: 0.085 * v, type: 'sine', pan });
      this.playFilteredNoiseDelayed({ duration: 0.18, gain: 0.095 * v, type: 'highpass', freq: 3400 * j, pan, attack: 0.002 });
      this.playFilteredNoiseDelayed({ duration: 0.14, gain: 0.075 * v, type: 'highpass', freq: 4600 * j, pan, delay: 0.03, attack: 0.002 });
      this.playFilteredNoiseDelayed({ duration: 0.11, gain: 0.055 * v, type: 'bandpass', freq: 2800 * j, q: 2.0, pan, delay: 0.065, attack: 0.003 });
      return;
    }
    if (material === 'wood') {
      // Minecraft authentic splintering snap and hollow wood fracture collapse
      this.playPannedEnvelope({ freqStart: 290 * j, freqEnd: 85 * j, duration: 0.13, gain: 0.095 * v, type: 'triangle', pan });
      this.playPannedEnvelope({ freqStart: 175 * j, freqEnd: 60 * j, duration: 0.1, gain: 0.07 * v, type: 'sine', pan, delay: 0.02 });
      this.playFilteredNoiseDelayed({ duration: 0.12, gain: 0.085 * v, type: 'bandpass', freq: 980 * j, q: 1.5, pan, attack: 0.004 });
      this.playFilteredNoiseDelayed({ duration: 0.09, gain: 0.065 * v, type: 'highpass', freq: 1750 * j, pan, delay: 0.035, attack: 0.004 });
      return;
    }
    if (material === 'stone' || material === 'metal') {
      // Minecraft authentic multi-burst crunchy stone crumble & fracture pop
      this.playPannedEnvelope({ freqStart: (material === 'metal' ? 580 : 320) * j, freqEnd: 95 * j, duration: 0.13, gain: 0.092 * v, type: 'triangle', pan });
      this.playFilteredNoiseDelayed({ duration: 0.14, gain: 0.095 * v, type: 'bandpass', freq: 1550 * j, q: 1.6, pan, attack: 0.003 });
      this.playFilteredNoiseDelayed({ duration: 0.1, gain: 0.075 * v, type: 'bandpass', freq: 2150 * j, q: 1.8, pan, delay: 0.025, attack: 0.003 });
      this.playFilteredNoiseDelayed({ duration: 0.08, gain: 0.055 * v, type: 'highpass', freq: 2800 * j, pan, delay: 0.05, attack: 0.003 });
      return;
    }
    // dirt / grass / sand / snow / leaves / wool: satisfying earthy crumble pop
    this.playPannedEnvelope({ freqStart: 145 * j, freqEnd: 55 * j, duration: 0.11, gain: 0.078 * v, type: 'sine', pan });
    this.playFilteredNoiseDelayed({ duration: 0.14, gain: 0.088 * v, type: 'bandpass', freq: (material === 'snow' || material === 'sand' ? 1950 : 1220) * j, q: 1.0, pan, attack: 0.004 });
    this.playFilteredNoiseDelayed({ duration: 0.09, gain: 0.06 * v, type: 'bandpass', freq: (material === 'snow' ? 2600 : 1650) * j, q: 1.2, pan, delay: 0.03, attack: 0.004 });
  }

  blockPlace(material = 'stone', pan = 0, volume = 1) {
    const v = Math.max(0.15, Math.min(1, volume));
    const j = this.jitter(1, 0.07);
    const baseFreq = material === 'wood' ? 215 : material === 'stone' || material === 'metal' ? 310 : 155;
    this.playPannedEnvelope({ freqStart: baseFreq * j, freqEnd: baseFreq * 0.56 * j, duration: 0.075, gain: 0.072 * v, type: 'triangle', pan });
    this.playFilteredNoiseDelayed({ duration: 0.055, gain: 0.042 * v, type: 'bandpass', freq: (material === 'leaves' ? 1500 : 880) * j, q: 1.2, pan, attack: 0.004 });
  }

  mobVoice(kind: string, event: 'ambient' | 'hurt' | 'death' = 'ambient', pan = 0, volume = 1) {
    const v = Math.max(0.12, Math.min(1, volume));
    const hurtShift = event === 'hurt' ? 1.18 : event === 'death' ? 0.78 : 1.0;
    const durScale = event === 'death' ? 1.35 : event === 'hurt' ? 0.75 : 1.0;
    const j = this.jitter(hurtShift, 0.08);

    switch (kind) {
      case 'cow':
      case 'mooshroom':
        // Warm low Minecraft "Moooo" formant
        this.playPannedEnvelope({
          freqStart: 122 * j,
          freqEnd: 88 * j,
          duration: 0.48 * durScale,
          gain: 0.085 * v,
          type: 'sawtooth',
          pan,
          filterType: 'lowpass',
          filterFreq: 390 * j,
          filterQ: 2.2,
          attack: 0.045,
        });
        break;
      case 'pig':
        // Double nasal Minecraft "Oink-oink"
        this.playPannedEnvelope({
          freqStart: 195 * j,
          freqEnd: 255 * j,
          duration: 0.11 * durScale,
          gain: 0.072 * v,
          type: 'sawtooth',
          pan,
          filterType: 'bandpass',
          filterFreq: 640 * j,
          filterQ: 2.4,
          attack: 0.012,
        });
        if (event === 'ambient') {
          this.playPannedEnvelope({
            freqStart: 205 * j,
            freqEnd: 240 * j,
            duration: 0.09,
            gain: 0.056 * v,
            type: 'sawtooth',
            pan,
            delay: 0.13,
            filterType: 'bandpass',
            filterFreq: 660 * j,
            filterQ: 2.2,
            attack: 0.01,
          });
        }
        break;
      case 'sheep':
        // Vibrato "Baaaa"
        this.playPannedEnvelope({
          freqStart: 265 * j,
          freqEnd: 220 * j,
          duration: 0.36 * durScale,
          gain: 0.072 * v,
          type: 'sawtooth',
          pan,
          filterType: 'bandpass',
          filterFreq: 820 * j,
          filterQ: 1.9,
          attack: 0.025,
          vibratoHz: 18,
          vibratoDepth: 14,
        });
        break;
      case 'chicken':
        // Staccato "Cluck-cluck"
        this.playPannedEnvelope({ freqStart: 430 * j, freqEnd: 650 * j, duration: 0.065, gain: 0.056 * v, type: 'triangle', pan, attack: 0.008 });
        this.playPannedEnvelope({ freqStart: 560 * j, freqEnd: 360 * j, duration: 0.07, gain: 0.048 * v, type: 'triangle', pan, delay: 0.085, attack: 0.008 });
        break;
      case 'wolf':
        if (event === 'hurt' || event === 'death') {
          this.playPannedEnvelope({ freqStart: 540 * j, freqEnd: 320 * j, duration: 0.24 * durScale, gain: 0.07 * v, type: 'triangle', pan, attack: 0.015 });
        } else {
          this.playPannedEnvelope({ freqStart: 270 * j, freqEnd: 135 * j, duration: 0.14, gain: 0.075 * v, type: 'sawtooth', pan, filterType: 'lowpass', filterFreq: 880, attack: 0.01 });
        }
        break;
      case 'fox':
        this.playPannedEnvelope({ freqStart: 690 * j, freqEnd: 940 * j, duration: 0.11, gain: 0.058 * v, type: 'sine', pan, attack: 0.01 });
        this.playPannedEnvelope({ freqStart: 920 * j, freqEnd: 560 * j, duration: 0.1, gain: 0.046 * v, type: 'sine', pan, delay: 0.08, attack: 0.01 });
        break;
      case 'cat':
      case 'ocelot':
        this.playPannedEnvelope({ freqStart: 520 * j, freqEnd: 780 * j, duration: 0.14, gain: 0.056 * v, type: 'sine', pan, attack: 0.018 });
        this.playPannedEnvelope({ freqStart: 760 * j, freqEnd: 430 * j, duration: 0.18 * durScale, gain: 0.052 * v, type: 'triangle', pan, delay: 0.11, attack: 0.015 });
        break;
      case 'horse':
        this.playPannedEnvelope({
          freqStart: 420 * j,
          freqEnd: 290 * j,
          duration: 0.34 * durScale,
          gain: 0.072 * v,
          type: 'sawtooth',
          pan,
          filterType: 'bandpass',
          filterFreq: 960 * j,
          filterQ: 2.0,
          vibratoHz: 22,
          vibratoDepth: 36,
          attack: 0.02,
        });
        break;
      case 'donkey':
        this.playPannedEnvelope({ freqStart: 520 * j, freqEnd: 440 * j, duration: 0.15, gain: 0.068 * v, type: 'sawtooth', pan, filterType: 'bandpass', filterFreq: 920, attack: 0.015 });
        this.playPannedEnvelope({ freqStart: 275 * j, freqEnd: 215 * j, duration: 0.22 * durScale, gain: 0.072 * v, type: 'sawtooth', pan, delay: 0.17, filterType: 'bandpass', filterFreq: 680, attack: 0.018 });
        break;
      case 'llama':
        this.playPannedEnvelope({ freqStart: 220 * j, freqEnd: 255 * j, duration: 0.26 * durScale, gain: 0.058 * v, type: 'triangle', pan, attack: 0.03 });
        break;
      case 'goat':
        this.playPannedEnvelope({
          freqStart: 360 * j,
          freqEnd: 310 * j,
          duration: 0.28 * durScale,
          gain: 0.066 * v,
          type: 'sawtooth',
          pan,
          filterType: 'bandpass',
          filterFreq: 980,
          vibratoHz: 24,
          vibratoDepth: 18,
          attack: 0.02,
        });
        break;
      case 'bee':
        this.playPannedEnvelope({
          freqStart: 168 * j,
          freqEnd: 158 * j,
          duration: 0.22,
          gain: 0.042 * v,
          type: 'sawtooth',
          pan,
          filterType: 'bandpass',
          filterFreq: 440,
          vibratoHz: 32,
          vibratoDepth: 10,
          attack: 0.02,
        });
        break;
      case 'parrot':
        this.playPannedEnvelope({ freqStart: 1320 * j, freqEnd: 1780 * j, duration: 0.08, gain: 0.05 * v, type: 'sine', pan, attack: 0.008 });
        this.playPannedEnvelope({ freqStart: 1620 * j, freqEnd: 1180 * j, duration: 0.09, gain: 0.044 * v, type: 'sine', pan, delay: 0.095, attack: 0.008 });
        break;
      case 'frog':
        this.playPannedEnvelope({ freqStart: 135 * j, freqEnd: 225 * j, duration: 0.14 * durScale, gain: 0.064 * v, type: 'triangle', pan, filterType: 'lowpass', filterFreq: 520, attack: 0.015 });
        break;
      case 'dolphin':
        this.playPannedEnvelope({ freqStart: 1750 * j, freqEnd: 2550 * j, duration: 0.12, gain: 0.048 * v, type: 'sine', pan, attack: 0.008 });
        this.playPannedEnvelope({ freqStart: 2250 * j, freqEnd: 1850 * j, duration: 0.1, gain: 0.036 * v, type: 'sine', pan, delay: 0.13, attack: 0.008 });
        break;
      case 'polar_bear':
      case 'camel':
        this.playPannedEnvelope({ freqStart: 105 * j, freqEnd: 76 * j, duration: 0.34 * durScale, gain: 0.075 * v, type: 'sawtooth', pan, filterType: 'lowpass', filterFreq: 310, attack: 0.03 });
        break;
      case 'panda':
        this.playPannedEnvelope({ freqStart: 335 * j, freqEnd: 275 * j, duration: 0.24 * durScale, gain: 0.058 * v, type: 'triangle', pan, attack: 0.025 });
        break;
      case 'rabbit':
      case 'axolotl':
      case 'bat':
        this.playPannedEnvelope({
          freqStart: (kind === 'bat' ? 2100 : kind === 'axolotl' ? 1280 : 980) * j,
          freqEnd: (kind === 'bat' ? 1550 : kind === 'axolotl' ? 1640 : 760) * j,
          duration: 0.095,
          gain: 0.042 * v,
          type: 'sine',
          pan,
          attack: 0.008,
        });
        break;
      case 'turtle':
        this.playFilteredNoiseDelayed({ duration: 0.16, gain: 0.036 * v, type: 'lowpass', freq: 540 * j, pan, attack: 0.02 });
        break;
      case 'villager':
        // Classic Minecraft "Hmm!"
        this.playPannedEnvelope({
          freqStart: 188 * j,
          freqEnd: 162 * j,
          duration: 0.22 * durScale,
          gain: 0.068 * v,
          type: 'sawtooth',
          pan,
          filterType: 'bandpass',
          filterFreq: 560 * j,
          filterQ: 2.3,
          attack: 0.022,
        });
        break;
      case 'iron_golem':
        if (event !== 'ambient') {
          this.playPannedEnvelope({ freqStart: 240 * j, freqEnd: 110 * j, duration: 0.18, gain: 0.08 * v, type: 'triangle', pan, attack: 0.008 });
          this.playPannedEnvelope({ freqStart: 510 * j, freqEnd: 340 * j, duration: 0.14, gain: 0.045 * v, type: 'sine', pan, attack: 0.006 });
        }
        break;
      default:
        // Hostile monsters stay unobtrusive during ambient wandering; only short impact thud if hurt
        if (event !== 'ambient') {
          this.playPannedEnvelope({ freqStart: 145 * j, freqEnd: 82 * j, duration: 0.11, gain: 0.045 * v, type: 'triangle', pan, attack: 0.008 });
        }
        break;
    }
  }

  playerHurt() {
    this.playPannedEnvelope({ freqStart: 195, freqEnd: 72, duration: 0.14, gain: 0.14, type: 'triangle', attack: 0.004 });
    this.playFilteredNoiseDelayed({ duration: 0.11, gain: 0.11, type: 'lowpass', freq: 940, attack: 0.003 });
  }

  drownHurt() {
    this.playPannedEnvelope({ freqStart: 240, freqEnd: 110, duration: 0.14, gain: 0.075, type: 'sine' });
    this.waterSplash(0.8);
  }

  creeperHiss(pan = 0, volume = 1) {
    this.playFilteredNoiseDelayed({
      duration: 0.72,
      gain: 0.095 * Math.min(1, volume),
      type: 'highpass',
      freq: 1950,
      pan,
      attack: 0.025,
    });
  }

  ambientBird() {
    const f = 1450 + Math.random() * 400;
    this.playPannedEnvelope({
      freqStart: f,
      freqEnd: f * 1.28,
      duration: 0.12,
      gain: 0.038,
      type: 'sine',
      pan: (Math.random() - 0.5) * 0.9,
      attack: 0.01,
    });
    this.playPannedEnvelope({
      freqStart: f * 1.35,
      freqEnd: f * 1.02,
      duration: 0.14,
      gain: 0.032,
      type: 'sine',
      delay: 0.1,
      pan: (Math.random() - 0.5) * 0.9,
      attack: 0.01,
    });
  }

  ambientCricket() {
    const f = 3200 + Math.random() * 600;
    this.playPannedEnvelope({
      freqStart: f,
      freqEnd: f,
      duration: 0.06,
      gain: 0.022,
      type: 'triangle',
      pan: (Math.random() - 0.5) * 0.8,
      attack: 0.005,
    });
  }

  updateEnvironmentAmbient(dimension: string, isRaining: boolean, biome: string, isUnderground: boolean, inWater: boolean) {
    if (this.muted) return;
    if (dimension === 'nether') {
      if (Math.random() < 0.28) this.ambientLava((Math.random() - 0.5) * 0.8, 0.7);
    } else if (inWater) {
      if (Math.random() < 0.35) this.waterSwim();
    } else if (isUnderground) {
      const r = Math.random();
      if (r < 0.25) this.ambientCave();
      else if (r < 0.45) this.ambientDrip();
      else if (r < 0.6) this.ambientCavePebble();
    } else if (isRaining) {
      this.ambientRain(false);
    } else {
      const r = Math.random();
      if (biome === 'forest' || biome === 'birch_forest' || biome === 'flower_forest' || biome === 'meadow') {
        if (r < 0.32) this.ambientBird();
        else if (r < 0.52) this.ambientWind();
      } else {
        if (r < 0.35) this.ambientWind();
      }
    }
  }

  uiClick() {
    this.playPannedEnvelope({ freqStart: 620, freqEnd: 520, duration: 0.04, gain: 0.036, type: 'triangle', attack: 0.004 });
  }

  craft() {
    this.playPannedEnvelope({ freqStart: 420, freqEnd: 630, duration: 0.075, gain: 0.052, type: 'triangle', attack: 0.006 });
    this.playPannedEnvelope({ freqStart: 640, freqEnd: 840, duration: 0.08, gain: 0.045, type: 'sine', delay: 0.055, attack: 0.006 });
  }

  pickup() {
    const j = this.jitter(1, 0.1);
    this.playPannedEnvelope({ freqStart: 640 * j, freqEnd: 1180 * j, duration: 0.055, gain: 0.048, type: 'sine', attack: 0.004 });
  }

  trade() {
    this.playPannedEnvelope({ freqStart: 520, freqEnd: 780, duration: 0.09, gain: 0.055, type: 'sine', attack: 0.008 });
    this.playPannedEnvelope({ freqStart: 780, freqEnd: 1040, duration: 0.11, gain: 0.055, type: 'sine', delay: 0.08, attack: 0.008 });
  }

  chestOpen() {
    this.playPannedEnvelope({ freqStart: 195, freqEnd: 265, duration: 0.14, gain: 0.055, type: 'triangle', attack: 0.015 });
  }

  door(opening = true) {
    this.playPannedEnvelope({
      freqStart: opening ? 210 : 175,
      freqEnd: opening ? 155 : 115,
      duration: 0.11,
      gain: 0.06,
      type: 'triangle',
      attack: 0.008,
    });
    this.playFilteredNoiseDelayed({ duration: 0.055, gain: 0.035, type: 'bandpass', freq: 720, q: 1.4, delay: 0.025 });
  }

  sleep() {}

  eat() {
    this.playPannedEnvelope({ freqStart: 380, freqEnd: 560, duration: 0.1, gain: 0.045, type: 'sine', attack: 0.008 });
  }

  eatCrunch() {
    const j = this.jitter(1, 0.12);
    this.playFilteredNoiseDelayed({ duration: 0.075, gain: 0.052, type: 'bandpass', freq: 1450 * j, q: 1.2, attack: 0.005 });
  }

  drinkWater() {
    this.playFilteredNoise({ duration: 0.25, gain: 0.04, type: 'bandpass', freq: 720, q: 1.6 });
  }

  bowShoot(pan = 0, volume = 1) {
    const v = Math.max(0.2, Math.min(1, volume));
    this.playPannedEnvelope({ freqStart: 380, freqEnd: 165, duration: 0.09, gain: 0.055 * v, type: 'triangle', pan, attack: 0.004 });
    this.playFilteredNoiseDelayed({ duration: 0.08, gain: 0.045 * v, type: 'bandpass', freq: 1850, q: 1.4, pan, attack: 0.004 });
  }

  shear() {
    this.playFilteredNoiseDelayed({ duration: 0.04, gain: 0.055, type: 'highpass', freq: 2800, attack: 0.003 });
    this.playFilteredNoiseDelayed({ duration: 0.045, gain: 0.05, type: 'highpass', freq: 3200, delay: 0.06, attack: 0.003 });
  }

  milkCow() {
    this.playFilteredNoiseDelayed({ duration: 0.18, gain: 0.048, type: 'bandpass', freq: 880, q: 1.5, attack: 0.015 });
  }

  tillDirt() {
    this.blockPlace('dirt', 0, 0.85);
  }

  boneMeal() {
    this.playPannedEnvelope({ freqStart: 540, freqEnd: 920, duration: 0.11, gain: 0.045, type: 'sine', attack: 0.006 });
  }

  hitMob() {
    const j = this.jitter(1, 0.09);
    this.playPannedEnvelope({ freqStart: 155 * j, freqEnd: 58 * j, duration: 0.08, gain: 0.085, type: 'triangle', attack: 0.004 });
    this.playFilteredNoiseDelayed({ duration: 0.06, gain: 0.052, type: 'lowpass', freq: 920 * j, attack: 0.003 });
  }

  switchMode() {
    this.uiClick();
  }

  swing() {
    this.playFilteredNoiseDelayed({ duration: 0.07, gain: 0.028, type: 'bandpass', freq: 680, q: 1.1, attack: 0.006 });
  }

  // === KEPT: ENVIRONMENTAL & WEATHER AMBIENCE ===
  thunder() {
    this.playFilteredNoise({ duration: 2.8, gain: 0.22, type: 'lowpass', freq: 180, attack: 0.04 });
    this.playFilteredNoise({ duration: 1.6, gain: 0.14, type: 'bandpass', freq: 95, q: 0.7, attack: 0.12 });
  }

  explosion(pan = 0, volume = 1) {
    this.playFilteredNoise({
      duration: 0.75,
      gain: 0.18 * Math.min(1, volume),
      type: 'lowpass',
      freq: 260,
      pan,
      attack: 0.01,
    });
  }

  lavaHiss(pan = 0, volume = 1) {
    this.playFilteredNoise({
      duration: 0.55,
      gain: 0.065 * Math.min(1, volume),
      type: 'highpass',
      freq: 2600,
      pan,
      attack: 0.02,
    });
  }

  waterSplash(intensity = 1) {
    const k = Math.max(0.35, Math.min(1.5, intensity));
    const j = this.jitter(1, 0.08);
    // Minecraft authentic plunging water splash: low cavity displacement thump + frothy spray wash + droplet chirps
    this.playPannedEnvelope({ freqStart: 180 * j, freqEnd: 55 * j, duration: 0.14, gain: 0.08 * k, type: 'sine', attack: 0.005 });
    this.playFilteredNoise({ duration: 0.32, gain: 0.085 * k, type: 'bandpass', freq: 1050 * j, q: 0.95, attack: 0.008 });
    this.playFilteredNoiseDelayed({ duration: 0.22, gain: 0.05 * k, type: 'highpass', freq: 1750 * j, delay: 0.04, attack: 0.006 });
    this.playPannedEnvelope({ freqStart: 420 * j, freqEnd: 680 * j, duration: 0.08, gain: 0.035 * k, type: 'sine', delay: 0.06 });
  }

  waterSwim() {
    const j = this.jitter(1, 0.09);
    // Minecraft authentic rhythmic water swimming stroke: fluid churning formant + gentle surface wash
    this.playPannedEnvelope({ freqStart: 175 * j, freqEnd: 110 * j, duration: 0.16, gain: 0.045, type: 'sine', attack: 0.015 });
    this.playFilteredNoise({ duration: 0.26, gain: 0.042, type: 'bandpass', freq: 680 * j, q: 1.5, attack: 0.02 });
    this.playFilteredNoiseDelayed({ duration: 0.18, gain: 0.028, type: 'bandpass', freq: 1250 * j, q: 1.1, delay: 0.035, attack: 0.015 });
  }

  ambientRain(isThunder = false) {
    this.playFilteredNoise({
      duration: 0.95,
      gain: isThunder ? 0.075 : 0.048,
      type: 'bandpass',
      freq: isThunder ? 1400 : 1850,
      q: 0.55,
      attack: 0.15,
    });
  }

  ambientWind() {
    this.playFilteredNoise({
      duration: 2.8,
      gain: 0.035,
      type: 'bandpass',
      freq: 380 + Math.random() * 220,
      q: 1.8,
      attack: 0.85,
    });
  }

  ambientCave() {
    this.playTone({ freqStart: 58 + Math.random() * 14, freqEnd: 46, duration: 3.6, gain: 0.03, type: 'sine' });
    this.playFilteredNoise({ duration: 2.6, gain: 0.02, type: 'lowpass', freq: 140, attack: 0.9 });
  }

  ambientDrip() {
    const f = 920 + Math.random() * 520;
    this.playTone({
      freqStart: f,
      freqEnd: f * 0.62,
      duration: 0.11,
      gain: 0.032,
      type: 'sine',
      pan: (Math.random() - 0.5) * 0.8,
    });
  }

  ambientCavePebble() {
    this.playFilteredNoise({
      duration: 0.16,
      gain: 0.026,
      type: 'highpass',
      freq: 2100,
      pan: (Math.random() - 0.5) * 0.9,
      attack: 0.01,
    });
  }

  ambientLava(pan = 0, volume = 1) {
    this.playFilteredNoise({
      duration: 1.1,
      gain: 0.04 * Math.min(1, volume),
      type: 'lowpass',
      freq: 240,
      pan,
      attack: 0.2,
    });
  }

  ambientWater(pan = 0, volume = 1) {
    this.playFilteredNoise({
      duration: 1.25,
      gain: 0.034 * Math.min(1, volume),
      type: 'bandpass',
      freq: 820,
      q: 0.9,
      pan,
      attack: 0.25,
    });
  }

  ambientBiome(biome?: string, _isNight = false, isWinter = false) {
    // Only gentle wind / ocean waves / rustling leaves — NO bird/cricket cries!
    if (biome === 'ocean' || biome === 'warm_ocean' || biome === 'stony_shore') {
      this.ambientWater((Math.random() - 0.5) * 0.5, 1.1);
    } else if (isWinter || biome === 'mountains' || biome === 'snowy_plains' || biome === 'ice_spikes' || biome === 'desert' || biome === 'badlands') {
      this.ambientWind();
    } else if (Math.random() < 0.65) {
      this.playFilteredNoise({
        duration: 2.1,
        gain: 0.022,
        type: 'bandpass',
        freq: 520 + Math.random() * 180,
        q: 1.4,
        attack: 0.7,
      });
    }
  }

  flintIgnite() {
    this.playFilteredNoise({
      duration: 0.14,
      gain: 0.14,
      type: 'highpass',
      freq: 2200,
      q: 1.5,
      attack: 0.004,
    });
    this.playTone({
      freqStart: 1350,
      freqEnd: 780,
      duration: 0.08,
      gain: 0.07,
      type: 'triangle',
    });
  }

  portalTravel() {
    this.playFilteredNoise({
      duration: 0.75,
      gain: 0.12,
      type: 'bandpass',
      freq: 520,
      q: 1.1,
      attack: 0.18,
    });
    this.playTone({
      freqStart: 190,
      freqEnd: 460,
      duration: 0.62,
      gain: 0.085,
      type: 'sine',
    });
  }

  petHappy() {
    this.playTone({ freqStart: 560, freqEnd: 780, duration: 0.12, gain: 0.055, type: 'sine' });
    this.playPannedEnvelope({ freqStart: 780, freqEnd: 1040, duration: 0.14, gain: 0.045, type: 'triangle', delay: 0.08 });
  }

  fishingCast() {
    this.playFilteredNoise({ duration: 0.14, gain: 0.048, type: 'bandpass', freq: 1450, q: 1.8, attack: 0.01 });
    this.playPannedEnvelope({ freqStart: 520, freqEnd: 240, duration: 0.12, gain: 0.04, type: 'sine', delay: 0.1 });
  }

  fishingBite() {
    this.playFilteredNoise({ duration: 0.18, gain: 0.075, type: 'bandpass', freq: 920, q: 1.1, attack: 0.008 });
    this.playTone({ freqStart: 420, freqEnd: 720, duration: 0.11, gain: 0.06, type: 'triangle' });
  }

  fishingCatch() {
    this.playTone({ freqStart: 523.25, freqEnd: 659.25, duration: 0.12, gain: 0.065, type: 'triangle' });
    this.playPannedEnvelope({ freqStart: 659.25, freqEnd: 783.99, duration: 0.14, gain: 0.06, type: 'triangle', delay: 0.09 });
    this.playPannedEnvelope({ freqStart: 783.99, freqEnd: 1046.5, duration: 0.22, gain: 0.065, type: 'sine', delay: 0.18 });
  }

  campfireSizzle(pan = 0, volume = 0.5) {
    this.playFilteredNoise({ duration: 0.22, gain: 0.032 * volume, type: 'highpass', freq: 3400, pan, attack: 0.02 });
  }
}

export const audio = new AmbientAudio();
