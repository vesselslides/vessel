import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { Presentation } from '../../shared/gen/presentation_pb';
import { applyLyrics, applyTheme, setSongKey } from '../../shared/pro/edit';
import { chordSheetLines, chordsInKey, guessKey, hasChords, prettyChord, splitInline } from '../../shared/chords';
import { tidyLyrics } from '../../shared/import/lyrics';
import { parsePlaylistFile, playlistViews } from '../../shared/pro/playlist';
import { decodeService, encodeService, newServiceId, type Service, type ServiceItem } from '../../shared/pro/service';
import {
  createPresentation,
  parseLyrics,
  parsePresentation,
  presentationToDeck,
  serializePresentation,
  uuidOf
} from '../../shared/pro/presentation';
import { addMediaSlides, addSlideImage, appendPresentation, resizePresentation, selectArrangement, setPresentationTimer, setSlideAdvance, setSlideBackground } from '../../shared/pro/edit';
import { EMPTY_THEME_LIBRARY, findTheme, type Theme, type ThemeLibrary } from '../../shared/theme';
import type { PresenterState, RemoteCommand, RemoteRole, RemoteState, RemoteStatus } from '../../shared/remote';
import type { AppCommand } from '../../shared/shortcuts';
import { isRunning, pauseTimer, resetTimer, startTimer } from '../../shared/timer';
import {
  INITIAL_LIVE,
  INITIAL_STAGE,
  type Background,
  type Deck,
  type DisplayInfo,
  type LiveState,
  type LibraryFolders,
  type LibraryItem,
  type MediaFolder,
  type MediaItem,
  type OpenedFile,
  type PlaylistFileInfo,
  type Settings,
  type SlideAdvance,
  type SlideView,
  type StageSlide,
  type StageState
} from '../../shared/types';
import { Editor, type Apply } from './Editor';
import { jumpForKey, nextEnabled, slideForNumber } from '../../shared/hotkeys';
import { layoutAt, nextClick, placeLabel, previousClick, slideshowFrames, stepsOf } from '../../shared/slideshow';
import { backgroundForSlide, rememberCleared } from '../../shared/live';
import { LIBRARY_MIME, Sidebar } from './Sidebar';
import { KeyButton } from './KeyButton';
import { dropSide, dropSlideOn, openGroupMenu, openSlideMenu, SLIDE_DRAG, type DropSide } from './slideMenus';
import { SlideLookDialog, type SlideLookTarget } from './LookDialog';
import { isSelectAll, useSlideSelection } from './selection';
import { RemoteDialog } from './RemoteDialog';
import { ShortcutsDialog } from './ShortcutsDialog';
import { ImportDialog } from './ImportDialog';
import { ExportDialog, type ExportScope } from './ExportDialog';
import { exportSong, presenterSlidesJob, type ExportEntry, type ExportFormat, type ExportOptions } from '../../shared/exports';
import { ExportVesselDialog, VesselPreviewDialog, type ExportChoice } from './VesselFileDialogs';
import type { VesselChoice, VesselKind, VesselPreview } from '../../shared/vesselFile';
import { copyrightLine, hasCopyrightDetails, isScripture, localDate, showsCopyright, songInfoOf, usageKey, withSongInfo } from '../../shared/ccli';
import { BiblePanel } from './BiblePanel';
import { AudioPlayer, type AudioTrack } from './AudioPlayer';
import { binKindOf, mediaName } from '../../shared/media';
import { backgroundForPath } from '../../shared/pro/background';
import { BibleIcon, CheckIcon, HelpIcon, ImageIcon, ImportIcon, MutedIcon, NewSongIcon, OpenIcon, PlayIcon, PlaylistIcon, RemoteIcon, FontIcon, RepeatIcon, SaveIcon, SettingsIcon, SoundIcon, ThemesIcon, TimerIcon, VesselMark, WarningIcon } from './Icons';
import { ModeSwitch, ScreensButton, ToolButton } from './Toolbar';
import { CommandPalette, type PaletteAction } from './CommandPalette';
import { WelcomeDialog } from './WelcomeDialog';
import { Tour, type TourStep } from './Tour';
import { PreferencesDialog, type Section as PrefsSection } from './PreferencesDialog';
import { TimerDialog } from './TimerDialog';
import { CcliDialog } from './CcliDialog';
import { normalizeStageLayout, type StageLayout } from '../../shared/stage';
import { setGroupDefinitions } from '../../shared/groups';
import { setBackgroundDefaults } from '../../shared/pro/background';
import type { DocumentImportReport, DocumentKind, ImportOptions } from '../../shared/import';
import { StagePanel } from './StagePanel';
import { PresenterPanel } from './PresenterPanel';
import { MessagePanel } from './MessagePanel';
import { VideoTransport } from './VideoTransport';
import { PlanningCenterDialog, type PcoImport } from './PlanningCenterDialog';
import { findLibrarySong, lyricsToSongText, parseCopyright, planName } from '../../shared/planningCenter';
import { LowerThirdPanel } from './LowerThirdPanel';
import { normalizeLowerThirds, rememberLowerThird } from '../../shared/lowerThirds';
import { normalizeMessages, rememberMessage } from '../../shared/messages';
import { mediaPathsOf, relinkMedia, usesAny } from '../../shared/pro/relink';
import { pauseClock, playClock, startClock } from '../../shared/videoClock';
import { actionForTrigger, normalizeMidi, type ControlAction } from '../../shared/control';
import { listenMidi } from './midi';
import { ThemeDialog } from './ThemeDialog';
import { MEDIA_MIME, MediaBin } from './MediaBin';
import { AudienceView, MediaView, showMediaLooks } from './AudienceView';
import { SlideCanvas } from './SlideCanvas';
import './styles.css';
import { fontsKnown, missingFonts, startVesselFonts, useFontsVersion } from './fonts';
import { FontsDialog } from './FontsDialog';

// Vessel's own fonts and stand-ins for missing ones, in this window too.
startVesselFonts();

interface LoadedDeck {
  deck: Deck;
  presentation: Presentation;
  path?: string;
  dirty: boolean;
  /** Earlier versions for undo, oldest first, and undone versions for redo. */
  past: Presentation[];
  future: Presentation[];
}

const HISTORY_LIMIT = 200;

/**
 * The playlist being worked on. A new playlist has no file (path null) until
 * its first song or header is added, so naming one and leaving it empty
 * leaves nothing behind. `key` tells apart separate opens of the same name.
 */
interface OpenService {
  key: string;
  path: string | null;
  service: Service;
}

/** The key a song is played in: its own, or one worked out from its chords. */
const playKey = (deck: Deck | undefined): string | undefined => deck?.key?.play ?? guessKey(deck?.slides.flatMap((s) => (s.chords ?? []).map((c) => c.chord)) ?? []) ?? undefined;

/** A slide as the stage shows it, with its chords in the key it's played in. */
/** A slide for the stage screen; a slideshow's comes as a picture at its click, with the speaker notes. */
const stageSlide = (s: SlideView | undefined, deck?: Deck, build = 0): StageSlide | null =>
  s
    ? {
        text: s.text,
        label: s.label,
        groupName: s.groupName,
        groupColor: s.groupColor,
        ...(s.chords?.length ? { chords: chordsInKey(s.chords, deck?.key), key: playKey(deck) } : {}),
        ...(deck?.slideshow
          ? {
              picture: { layout: layoutAt(s.layout, build), place: placeLabel(deck, { index: deck.slides.indexOf(s), build }), index: deck.slides.indexOf(s), build },
              ...(s.notes ? { notes: s.notes } : {})
            }
          : {})
      }
    : null;

const fileName = (path: string): string => path.split(/[\\/]/).pop()?.replace(/\.pro$/i, '') ?? path;

function NewSongDialog({ onCreate, onCancel }: { onCreate: (name: string, lyrics: string, keepChords: boolean) => void; onCancel: () => void }): React.JSX.Element {
  const [name, setName] = useState('');
  const [lyrics, setLyrics] = useState('');
  const [keepChords, setKeepChords] = useState(true);
  const chordsPasted = useMemo(() => hasChords(lyrics), [lyrics]);
  return (
    <div className="modal-backdrop" onMouseDown={onCancel}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <h2>New song or presentation</h2>
        <input autoFocus placeholder="Title" value={name} onChange={(e) => setName(e.target.value)} />
        <textarea
          placeholder={'[Verse 1]\nFirst slide line one\nFirst slide line two\n\nSecond slide\n\n[Chorus]\nChorus slide'}
          value={lyrics}
          onChange={(e) => setLyrics(e.target.value)}
        />
        <p className="hint">
          Blank lines separate slides. A line like [Chorus] starts a group. Paste a chord sheet as it is: chords above the words or in brackets ([G]Amazing). Leave the
          words empty to start with a blank slide and type in Edit.
        </p>
        {chordsPasted && (
          <label className="pref-check">
            <input type="checkbox" checked={keepChords} onChange={(e) => setKeepChords(e.target.checked)} />
            Keep the chords for the band (the audience sees only the words)
          </label>
        )}
        <div className="modal-actions">
          <button onClick={onCancel}>Cancel</button>
          <button className="primary" disabled={!name.trim()} onClick={() => onCreate(name.trim(), lyrics, chordsPasted && keepChords)}>
            {lyrics.trim() ? 'Create' : 'Create empty'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** A song to learn on: its words say what to try. */
const PRACTICE_SONG = 'Practice song';
const PRACTICE_LYRICS = `[Verse 1]
Welcome to Vessel
This is a practice song

Click a slide
to show it on the screen

[Chorus]
Press the right arrow
for the next slide

Press Esc to clear the words
and full stop for a black screen

[Verse 2]
Nothing here is real
so try anything you like

Delete this song
whenever you are done`;

/** The media bin's usual height, and the range it can be dragged to. */
const MEDIA_DEFAULT = 230;
const clampMedia = (h: number): number => Math.round(Math.min(Math.max(110, window.innerHeight * 0.55), Math.max(110, h)));

/** Timer lengths offered in the menus. */
const TIMER_SECONDS = [3, 5, 8, 10, 15, 20, 30, 45, 60, 120];

/** "8s", "1m 30s"; in words ("8 seconds", "1 minute") when `long`. */
function formatSeconds(seconds: number, long = false): string {
  if (!long) return seconds >= 60 ? `${Math.floor(seconds / 60)}m${seconds % 60 ? ` ${seconds % 60}s` : ''}` : `${seconds}s`;
  if (seconds >= 60 && seconds % 60 === 0) return `${seconds / 60} minute${seconds === 60 ? '' : 's'}`;
  return `${seconds} second${seconds === 1 ? '' : 's'}`;
}

/** Media being dropped: a media bin item's path, or files from Finder or Explorer. */
interface MediaDrop {
  binPath: string;
  files: string[];
}

const isMediaDrag = (dt: DataTransfer): boolean => dt.types.includes(MEDIA_MIME) || dt.types.includes('Files');

/**
 * The media in a drop, read while the drop event lasts; null when there's none.
 * Files from Finder or Explorer count only if they're all pictures or videos:
 * songs, documents and the rest dropped with them are imported as usual instead.
 */
function mediaDropOf(dt: DataTransfer): MediaDrop | null {
  const binPath = dt.getData(MEDIA_MIME);
  if (binPath) return { binPath, files: [] };
  const files = window.vessel.pathsOfFiles([...dt.files]);
  const visual = (f: string): boolean => binKindOf(f) === 'image' || binKindOf(f) === 'video';
  return files.length && files.every(visual) ? { binPath: '', files } : null;
}

/** Drop pictures or videos here for new slides with no words. */
function NewMediaSlide({ first = false, onDropMedia }: { first?: boolean; onDropMedia: (drop: MediaDrop) => void }): React.JSX.Element {
  const [hint, setHint] = useState(false);
  return (
    <div
      className={`slide-tile new-media-slide ${hint ? 'drop-media' : ''}`}
      onDragOver={(e) => {
        if (!isMediaDrag(e.dataTransfer)) return;
        e.preventDefault();
        setHint(true);
      }}
      onDragLeave={() => setHint(false)}
      onDrop={(e) => {
        setHint(false);
        const media = mediaDropOf(e.dataTransfer);
        if (!media) return;
        e.preventDefault();
        e.stopPropagation();
        onDropMedia(media);
      }}
    >
      <span>+</span>
      <span>{first ? 'Drop here for a new first slide' : 'Drop here for a new slide'}</span>
    </div>
  );
}

function SlideTile({
  slide,
  index,
  live,
  build,
  next,
  chosen = false,
  onClick,
  onMenu,
  onDropSlide,
  onDropMedia
}: {
  slide: SlideView;
  index: number;
  live: boolean;
  /** Slideshows: clicks made on the live slide (what's still to come shows faintly). */
  build?: number;
  /** The slide Next (→ or Space) will show. */
  next: boolean;
  /** Chosen (⌘/Ctrl-click, Shift-click or ⌘A), for the right-click menu to change. */
  chosen?: boolean;
  onClick: (e: React.MouseEvent) => void;
  onMenu: () => void;
  /** A slide dropped on this one's left half (before it) or right half (after it). */
  onDropSlide: (drag: { groupId: string; cueId: string }, side: DropSide) => void;
  /** A picture or video dropped on the slide (from the media bin, or files from Finder or Explorer) becomes its background. */
  onDropMedia: (drop: MediaDrop) => void;
}): React.JSX.Element {
  const [dropHint, setDropHint] = useState<DropSide | 'media' | null>(null);
  return (
    <button
      className={`slide-tile ${live ? 'live' : ''} ${next ? 'next' : ''} ${chosen ? 'chosen' : ''} ${dropHint ? `drop-${dropHint}` : ''} ${slide.enabled ? '' : 'disabled'}`}
      aria-pressed={chosen || undefined}
      aria-current={live ? 'true' : undefined}
      title={slide.enabled ? undefined : 'Turned off: Next and Previous skip it. Click to show it anyway; right-click to turn it back on.'}
      onClick={onClick}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu();
      }}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(SLIDE_DRAG, JSON.stringify({ groupId: slide.groupId, cueId: slide.cueId }));
        e.dataTransfer.effectAllowed = 'move';
      }}
      onDragOver={(e) => {
        const kind = e.dataTransfer.types.includes(SLIDE_DRAG) ? dropSide(e) : isMediaDrag(e.dataTransfer) ? 'media' : null;
        if (!kind) return;
        e.preventDefault();
        setDropHint(kind);
      }}
      onDragLeave={() => setDropHint(null)}
      onDrop={(e) => {
        setDropHint(null);
        const media = mediaDropOf(e.dataTransfer);
        if (media) {
          e.preventDefault();
          e.stopPropagation();
          return onDropMedia(media);
        }
        const raw = e.dataTransfer.getData(SLIDE_DRAG);
        if (raw) onDropSlide(JSON.parse(raw) as { groupId: string; cueId: string }, dropSide(e));
      }}
    >
      <div className="slide-canvas">
        {slide.background && <MediaView bg={slide.background} muted thumbnail />}
        <SlideCanvas layout={slide.layout} step={live ? build : undefined} ghost />
        {slide.background && <span className="bg-badge">{slide.background.kind === 'video' ? <PlayIcon size={11} /> : <ImageIcon size={11} />}</span>}
        {!slide.enabled && <span className="off-badge">Off</span>}
      </div>
      <div className="slide-caption" style={{ background: slide.groupColor }}>
        <span>{index + 1}</span>
        <span className="slide-group">{slide.groupName || slide.label}</span>
        {stepsOf(slide) > 0 && (
          <span className="clicks-badge" title={`${stepsOf(slide)} click${stepsOf(slide) === 1 ? '' : 's'} before the next slide`}>
            {live ? `click ${build ?? 0}/${stepsOf(slide)}` : `${stepsOf(slide)} click${stepsOf(slide) === 1 ? '' : 's'}`}
          </span>
        )}
        {live && <span className="tile-tag live">Live</span>}
        {next && <span className="tile-tag next">Next</span>}
        {slide.advance && (
          <span className="timer-badge" title={`Moves on by itself after ${formatSeconds(slide.advance.seconds, true)}${slide.advance.to === 'first' ? ', back to the first slide' : ''}`}>
            {slide.advance.to === 'first' ? <RepeatIcon size={11} /> : <TimerIcon size={11} />} {formatSeconds(slide.advance.seconds)}
          </span>
        )}
      </div>
    </button>
  );
}

function Operator(): React.JSX.Element {
  const [decks, setDecks] = useState<LoadedDeck[]>([]);
  // Async flows (opening the next song mid-service) need decks added this tick.
  const decksRef = useRef<LoadedDeck[]>([]);
  decksRef.current = decks;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [library, setLibrary] = useState<LibraryItem[]>([]);
  /** Set by an import: check the opened presentation's fonts. */
  const checkFontsAfterImport = useRef(false);
  const [libraryFolders, setLibraryFolders] = useState<LibraryFolders[]>([]);
  const [playlistFiles, setPlaylistFiles] = useState<PlaylistFileInfo[]>([]);
  const [service, setService] = useState<OpenService | null>(null);
  const serviceRef = useRef<OpenService | null>(null);
  serviceRef.current = service;
  // Playlist writes run one after another, so a new playlist's file is created exactly once.
  const writeChain = useRef<Promise<void>>(Promise.resolve());
  /** Service row the selected presentation came from, and the row on screen. */
  const [currentRow, setCurrentRow] = useState<number | null>(null);
  const [liveRow, setLiveRow] = useState<number | null>(null);
  /** The slide on screen; `build` counts the clicks made on a slideshow slide. */
  const [liveSlide, setLiveSlide] = useState<{ deckId: string; index: number; build: number } | null>(null);
  const [live, setLive] = useState<LiveState>(INITIAL_LIVE);
  // The newest live state we sent. React state only catches up when main echoes
  // it back, so quick successive actions must build on this, not on `live`.
  const liveRef = useRef<LiveState>(INITIAL_LIVE);
  /**
   * Media the operator cleared: moving through the song (→, ←, a group's key)
   * doesn't bring it back, but clicking a slide with media does.
   */
  const clearedMedia = useRef<string | null>(null);
  const pushLive = useCallback((patch: Partial<LiveState> | ((prev: LiveState) => Partial<LiveState>)) => {
    const prev = liveRef.current;
    const next = { ...prev, ...(typeof patch === 'function' ? patch(prev) : patch) };
    // A new background video starts from the beginning; anything else has no clock.
    const video = next.background?.kind === 'video' ? next.background.path : null;
    if (!video) next.videoClock = null;
    else if (next.videoClock?.path !== video) next.videoClock = startClock(video, Date.now());
    liveRef.current = next;
    window.vessel.setLive(next);
  }, []);
  const [media, setMedia] = useState<MediaItem[]>([]);
  const [displays, setDisplays] = useState<DisplayInfo[]>([]);
  const [outputDisplay, setOutputDisplay] = useState<number | null>(null);
  const [stageDisplay, setStageDisplay] = useState<number | null>(null);
  const [stage, setStage] = useState<StageState>(INITIAL_STAGE);
  // Same pattern as liveRef: build on the newest state we sent, not on React's copy.
  const stageRef = useRef<StageState>(INITIAL_STAGE);
  const pushStage = useCallback(
    (patch: Partial<StageState>) => {
      const next = { ...stageRef.current, ...patch };
      stageRef.current = next;
      window.vessel.setStage(next);
      // A message showing {timer} follows the stage timer.
      const message = liveRef.current.message;
      if (patch.timer && message) pushLive({ message: { ...message, timer: patch.timer } });
    },
    [pushLive]
  );
  const [showNewSong, setShowNewSong] = useState(false);
  const [showImport, setShowImport] = useState(false);
  /** Share as a Vessel file: open with this kind chosen. */
  const [exportVessel, setExportVessel] = useState<VesselKind | null>(null);
  /** File ▸ Export, opened for the presentation or the service. */
  const [exportScope, setExportScope] = useState<ExportScope | 'open' | null>(null);
  /** Vessel files opened and waiting for a choice of what to add, first one shown. */
  const [vesselQueue, setVesselQueue] = useState<VesselPreview[]>([]);
  const [showBible, setShowBible] = useState(false);
  const [mediaFolders, setMediaFolders] = useState<MediaFolder[]>([]);
  /** Audio from the media bin, playing in the Live panel. */
  const [audio, setAudio] = useState<AudioTrack | null>(null);
  const [showCcli, setShowCcli] = useState(false);
  const [showPrefs, setShowPrefs] = useState(false);
  const [showPco, setShowPco] = useState(false);
  const [showPalette, setShowPalette] = useState(false);
  /** The welcome window: on the first start with an empty library, and from Help ▸ Welcome. */
  const [showWelcome, setShowWelcome] = useState(false);
  const [showTour, setShowTour] = useState(false);
  /** "Take a one-minute tour?", offered once after the welcome. */
  const [tourOffer, setTourOffer] = useState(false);
  const welcomeChecked = useRef(false);
  useEffect(() => {
    if (!settings || welcomeChecked.current) return;
    welcomeChecked.current = true;
    if (!settings.welcomed) {
      // Once, on the first start (the sample songs are already in the library by then).
      setShowWelcome(true);
      void window.vessel.updateSettings({ welcomed: true }).then(setSettings);
    }
  }, [settings]);
  /** A passage or words for the Bible to look up (from the palette). */
  const [bibleRequest, setBibleRequest] = useState<{ query: string; key: number } | null>(null);
  /** The media bin's height: dragged from its top edge, remembered in settings. */
  const [mediaHeight, setMediaHeight] = useState(MEDIA_DEFAULT);
  const [mediaDrag, setMediaDrag] = useState(false);
  useEffect(() => {
    if (settings?.mediaBinHeight) setMediaHeight(clampMedia(settings.mediaBinHeight));
  }, [settings?.mediaBinHeight]);
  const startMediaDrag = (e: React.PointerEvent<HTMLDivElement>): void => {
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const startY = e.clientY;
    const startH = mediaHeight;
    let h = startH;
    setMediaDrag(true);
    const move = (ev: PointerEvent): void => {
      h = clampMedia(startH - (ev.clientY - startY));
      setMediaHeight(h);
    };
    const up = (): void => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      setMediaDrag(false);
      if (h !== startH) void window.vessel.updateSettings({ mediaBinHeight: h }).then(setSettings);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
  };
  /** Bumped to open the Screens panel from the Live column. */
  const [screensRequest, setScreensRequest] = useState(0);
  /** Where Preferences opens (Screens ▸ Stream Output ▸ How It Looks opens Screens). */
  const [prefsSection, setPrefsSection] = useState<PrefsSection | undefined>(undefined);
  /** Bumped when Bibles are added outside the Bible panel (by dropping a file), so it reloads its list. */
  const [bibleVersion, setBibleVersion] = useState(0);
  /** The open passage (an unsaved presentation reused for each passage shown from the Bible). */
  const scriptureDeck = useRef<string | null>(null);
  /** The presentation that was selected when the Bible opened: "Add to …" puts passages there. */
  const [bibleTarget, setBibleTarget] = useState<string | null>(null);
  const [showThemes, setShowThemes] = useState(false);
  const [themes, setThemes] = useState<ThemeLibrary>(EMPTY_THEME_LIBRARY);
  const [status, setStatus] = useState('');
  const [mode, setMode] = useState<'show' | 'edit'>('show');
  /** Slide to scroll to and focus when the editor opens ("Edit text…" in Show). */
  const [focusCue, setFocusCue] = useState<string | null>(null);
  /** Digits typed so far for "number + Enter" slide jumps. */
  const [typedNumber, setTypedNumber] = useState('');

  const selected = decks.find((d) => d.deck.id === selectedId);
  // Show: slides chosen with ⌘/Ctrl-click, Shift-click or ⌘A, for the right-click menu to change together.
  const showOrder = useMemo(() => [...new Set(selected?.deck.slides.map((s) => s.cueId) ?? [])], [selected?.deck.slides]);
  const showSelection = useSlideSelection(showOrder);
  const showSelectionRef = useRef(showSelection);
  showSelectionRef.current = showSelection;
  const [lookTarget, setLookTarget] = useState<SlideLookTarget | null>(null);

  /** Media files that can't be found, among the open presentation's and the media bin's. Checked again when Vessel comes back to the front. */
  const [missing, setMissing] = useState<string[]>([]);
  const [focusCount, setFocusCount] = useState(0);
  useEffect(() => {
    const bump = (): void => setFocusCount((n) => n + 1);
    window.addEventListener('focus', bump);
    return () => window.removeEventListener('focus', bump);
  }, []);
  const selectedPresentation = selected?.presentation;
  const selectedMedia = useMemo(() => (selectedPresentation ? mediaPathsOf(selectedPresentation) : []), [selectedPresentation]);
  const mediaToCheck = [...selectedMedia, ...media.map((m) => m.path)].join('\n');
  useEffect(() => {
    let current = true;
    void window.vessel.missingMedia(mediaToCheck ? mediaToCheck.split('\n') : []).then((paths) => current && setMissing(paths));
    return () => {
      current = false;
    };
  }, [mediaToCheck, focusCount]);
  const deckMissing = selectedMedia.filter((p) => missing.includes(p));

  const updateDeck = useCallback((id: string, fn: (d: LoadedDeck) => LoadedDeck) => {
    setDecks((prev) => prev.map((d) => (d.deck.id === id ? fn(d) : d)));
  }, []);

  const withPresentation = (d: LoadedDeck, presentation: Presentation): LoadedDeck => ({
    ...d,
    presentation,
    deck: presentationToDeck(presentation, d.deck.id, d.path),
    dirty: true
  });

  const apply: Apply = (change) => {
    if (!selected) return;
    updateDeck(selected.deck.id, (d) => {
      let next: Presentation;
      try {
        next = change(d.presentation);
      } catch (err) {
        setStatus(`Edit failed: ${(err as Error).message}`);
        return d;
      }
      return { ...withPresentation(d, next), past: [...d.past, d.presentation].slice(-HISTORY_LIMIT), future: [] };
    });
  };

  const undo = useCallback(() => {
    if (!selectedId) return;
    updateDeck(selectedId, (d) =>
      d.past.length ? { ...withPresentation(d, d.past[d.past.length - 1]), past: d.past.slice(0, -1), future: [d.presentation, ...d.future] } : d
    );
  }, [selectedId, updateDeck]);

  const redo = useCallback(() => {
    if (!selectedId) return;
    updateDeck(selectedId, (d) =>
      d.future.length ? { ...withPresentation(d, d.future[0]), past: [...d.past, d.presentation], future: d.future.slice(1) } : d
    );
  }, [selectedId, updateDeck]);

  const refreshLibrary = useCallback(() => {
    void window.vessel.listLibrary().then(setLibrary);
    void window.vessel.listLibraryFolders().then(setLibraryFolders);
    void window.vessel.listPlaylists().then(setPlaylistFiles);
  }, []);

  useEffect(() => {
    void window.vessel.listDisplays().then(setDisplays);
    void window.vessel.listMedia().then(setMedia);
    void window.vessel.listMediaFolders().then(setMediaFolders);
    void window.vessel.loadThemes().then(setThemes);
    void window.vessel.getSettings().then((s) => {
      setSettings(s);
      // The stage display opens with the layout chosen last time.
      pushStage({ layout: normalizeStageLayout(s.stageLayout) });
    });
    void window.vessel.getMigration().then((m) => {
      if (m?.movedDocuments) setStatus('Lumen is now Vessel: your songs and playlists moved from Documents/Lumen to Documents/Vessel, and your settings came across.');
      else if (m?.copiedSettings.length) setStatus('Lumen is now Vessel: your settings, themes and media bin came across.');
    });
    refreshLibrary();
    const offStage = window.vessel.onStage(setStage);
    const offLive = window.vessel.onLive(setLive);
    const offLibrary = window.vessel.onLibraryChanged(refreshLibrary);
    return () => {
      offStage();
      offLive();
      offLibrary();
    };
  }, [refreshLibrary]);

  // Quitting with unsaved edits asks first (the check runs in the main process).
  const unsaved = decks.filter((d) => d.dirty).length;
  useEffect(() => window.vessel.setUnsavedCount(unsaved), [unsaved]);

  const addDeck = useCallback((presentation: Presentation, path?: string, dirty = false, select = true): LoadedDeck => {
    const id = crypto.randomUUID();
    const deck = presentationToDeck(presentation, id, path);
    if (!deck.name && path) deck.name = fileName(path);
    const loaded: LoadedDeck = { deck, presentation, path, dirty, past: [], future: [] };
    decksRef.current = [...decksRef.current, loaded];
    setDecks((prev) => [...prev, loaded]);
    if (select) setSelectedId(id);
    return loaded;
  }, []);

  /** Open a presentation file once; later calls reuse (and optionally select) it. */
  const openPath = useCallback(
    async (path: string, opts: { select?: boolean; arrangementName?: string } = {}): Promise<LoadedDeck | null> => {
      const select = opts.select ?? true;
      const existing = decksRef.current.find((d) => d.path === path);
      if (existing) {
        if (select) setSelectedId(existing.deck.id);
        return existing;
      }
      const file = await window.vessel.readFile(path);
      if (!file) {
        setStatus(`Not found on this computer: ${path}`);
        return null;
      }
      // Another call may have opened it while we were reading.
      const raced = decksRef.current.find((d) => d.path === file.path);
      if (raced) {
        if (select) setSelectedId(raced.deck.id);
        return raced;
      }
      let presentation = parsePresentation(file.bytes);
      const arrangement = opts.arrangementName && presentation.arrangements.find((a) => a.name === opts.arrangementName);
      if (arrangement) presentation = selectArrangement(presentation, uuidOf(arrangement.uuid));
      return addDeck(presentation, file.path, false, select);
    },
    [addDeck]
  );

  const rowForPath = (path: string | undefined): number | null => {
    if (!service || !path) return null;
    const i = service.service.items.findIndex((it) => it.kind === 'presentation' && it.path === path);
    return i >= 0 ? i : null;
  };

  const openFromLibrary = (path: string): void => {
    void openPath(path).then((d) => d && setCurrentRow(rowForPath(d.path)));
  };

  const changeStageLayout = (layout: StageLayout): void => {
    pushStage({ layout });
    void window.vessel.updateSettings({ stageLayout: layout }).then(setSettings);
  };

  const changeTransition = (ms: number): void => {
    pushLive({ transitionMs: ms });
    void window.vessel.updateSettings({ transitionMs: ms });
  };

  // Preferences ▸ Appearance: dark (the default), light, or the computer's setting.
  useEffect(() => {
    document.documentElement.dataset.theme = settings?.appearance ?? 'dark';
  }, [settings?.appearance]);

  /** New presentations get the slide size chosen in Preferences ▸ Screens. */
  const sized = (p: Presentation): Presentation => {
    const size = settings?.slideSize;
    return size ? resizePresentation(p, size.width, size.height) : p;
  };

  const openPresentations = async (): Promise<void> => {
    await addOpened(await window.vessel.openFiles('presentation'));
  };

  const importDocuments = async (opts: ImportOptions, kind?: DocumentKind): Promise<void> => {
    setShowImport(false);
    await addOpened(await window.vessel.importDocuments(opts, kind));
  };

  /** Saves a song made from a PowerPoint, Word or text file into the library and says what came across. */
  const addImportedDocument = async (presentation: Presentation, name: string, report: DocumentImportReport): Promise<{ message: string; path: string | null; name: string }> => {
    // Plain words get the default theme, like a new song.
    const song = report.look === 'lyrics' ? applyTheme(sized(presentation), findTheme(themes, themes.defaultId)) : presentation;
    const saved = await window.vessel.saveFile(serializePresentation(song), song.name || name);
    addDeck(song, saved ?? undefined, !saved);
    const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
    const notes = report.look === 'slideshow' ? [`a slideshow of ${plural(report.slides, 'slide')}`] : [plural(report.slides, 'slide'), plural(report.groups, 'group')];
    if (report.look === 'slideshow') {
      notes.push(report.clicks ? `${plural(report.clicks, 'click')} of animation (→ and Space go click by click)` : 'no click animations');
      if (report.stillEffects) notes.push(`${plural(report.stillEffects, 'effect')} (emphasis, motion paths or uncommon ones) shown in place without moving`);
    }
    if (report.repeats) notes.push(`a “Song order” arrangement for ${plural(report.repeats, 'repeat')}`);
    if (report.pictures) notes.push(plural(report.pictures, 'picture'));
    if (report.speakerNotes) notes.push(`speaker notes on ${plural(report.speakerNotes, 'slide')}, for the presenter remote`);
    if (report.hiddenSlides) notes.push(`${plural(report.hiddenSlides, 'hidden slide')} left out`);
    if (report.chords) notes.push(`${plural(report.chords, 'chord')}${report.key ? ` in ${prettyChord(report.key)}` : ''} kept for the band (the audience sees only the words)`);
    if (report.removedChordLines) notes.push(`${plural(report.removedChordLines, 'chord line')} left out`);
    if (report.ccli) notes.push('CCLI/copyright details moved into the song info');
    const skipped = Object.entries(report.skipped).map(([what, n]) => `${n} ${what}`);
    if (skipped.length) notes.push(`not brought across: ${skipped.join(', ')}`);
    return { message: `Imported “${song.name || name}” from ${report.source}: ${notes.join(', ')}.`, path: saved, name: song.name || name };
  };

  const openBible = (): void => {
    if (selectedId && selectedId !== scriptureDeck.current) setBibleTarget(selectedId);
    setShowBible(true);
  };

  /** Back to the presentation you were on, unless a passage is on screen (so → keeps moving through it). */
  const closeBible = (): void => {
    setShowBible(false);
    const passageLive = liveSlide !== null && liveSlide.deckId === scriptureDeck.current;
    if (!passageLive && bibleTarget && decksRef.current.some((d) => d.deck.id === bibleTarget)) setSelectedId(bibleTarget);
  };

  /** Put one slide of a passage on screen, reusing the one passage presentation. */
  const showScripture = (presentation: Presentation, index: number): void => {
    const existing = decksRef.current.find((d) => d.deck.id === scriptureDeck.current);
    let deck: Deck;
    // Listed under Open files as what it is: a copy on screen, not saved anywhere.
    const label = `${presentation.name} · on screen, not saved`;
    if (existing) {
      deck = { ...presentationToDeck(presentation, existing.deck.id), name: label };
      const replaced: LoadedDeck = { ...existing, presentation, deck, dirty: false, past: [], future: [] };
      decksRef.current = decksRef.current.map((d) => (d.deck.id === deck.id ? replaced : d));
      setDecks((prev) => prev.map((d) => (d.deck.id === deck.id ? replaced : d)));
      setSelectedId(deck.id);
    } else {
      const added = addDeck(presentation);
      deck = { ...added.deck, name: label };
      added.deck = deck;
      setDecks((prev) => prev.map((d) => (d.deck.id === deck.id ? { ...d, deck } : d)));
      scriptureDeck.current = deck.id;
    }
    goLiveDeck(deck, index, null);
    setStatus(`On screen: ${deck.slides[index]?.layout.boxes[1]?.text ?? presentation.name}. → and ← move through the verses.`);
  };

  /** Ask which presentation gets the passage: one that's open, or a song in the library. */
  const addScriptureTo = async (source: Presentation, name: string): Promise<void> => {
    const open = decksRef.current.filter((d) => d.deck.id !== scriptureDeck.current);
    const openPaths = new Set(open.map((d) => d.path).filter(Boolean));
    const songs = library.filter((s) => !openPaths.has(s.path)).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 150);
    const last = open.find((d) => d.deck.id === bibleTarget);
    const choice = await window.vessel.showMenu([
      { label: `Add ${name} to…`, enabled: false },
      ...(last ? [{ id: `open:${last.deck.id}`, label: `${last.deck.name || 'Untitled'} (last used)` }, { type: 'separator' as const }] : []),
      ...open.filter((d) => d !== last).map((d) => ({ id: `open:${d.deck.id}`, label: `${d.deck.name || 'Untitled'}${d.dirty ? ' *' : ''}` })),
      ...(songs.length ? [{ label: 'A song in the library', submenu: songs.map((s) => ({ id: `file:${s.path}`, label: s.name })) }] : []),
      ...(!open.length && !songs.length ? [{ label: 'No presentations yet. Use Save to library instead.', enabled: false }] : [])
    ]);
    if (!choice) return;
    const deckId = choice.startsWith('open:') ? choice.slice(5) : (await openPath(choice.slice(5), { select: false }))?.deck.id;
    const target = deckId && decksRef.current.find((d) => d.deck.id === deckId);
    if (!target) return setStatus('That presentation couldn’t be opened.');
    setBibleTarget(target.deck.id);
    updateDeck(target.deck.id, (d) => {
      const next = appendPresentation(d.presentation, source).presentation;
      return { ...withPresentation(d, next), past: [...d.past, d.presentation].slice(-HISTORY_LIMIT), future: [] };
    });
    setStatus(`Added ${name} (${source.cues.length} slide${source.cues.length === 1 ? '' : 's'}) to the end of “${target.deck.name || 'Untitled'}”. Save it to keep them.`);
  };

  /** Ask which service playlist gets the passage: the open one, another, or a new one. */
  const addScriptureToService = async (presentation: Presentation, name: string): Promise<void> => {
    const current = serviceRef.current;
    const others = playlistFiles.filter((p) => p.path !== current?.path);
    const today = new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
    const choice = await window.vessel.showMenu([
      { label: `Add ${name} to…`, enabled: false },
      ...(current ? [{ id: 'current', label: `${current.service.name || 'This service'} (open now)` }, { type: 'separator' as const }] : []),
      ...others.slice(0, 40).map((p) => ({ id: `file:${p.path}`, label: p.name })),
      ...(others.length ? [{ type: 'separator' as const }] : []),
      { id: 'new', label: `New playlist “${today}”` }
    ]);
    if (!choice) return;
    if (choice === 'new') newPlaylist(today);
    else if (choice.startsWith('file:')) await selectPlaylist(choice.slice(5));
    if (!serviceRef.current) return setStatus('That playlist couldn’t be opened.');
    await keepScripture(presentation, name, true);
  };

  /** Save a passage into the library, optionally adding it to the end of the service. */
  const keepScripture = async (presentation: Presentation, name: string, addToService: boolean): Promise<void> => {
    const path = await window.vessel.saveFile(serializePresentation(presentation), name);
    if (!path) return setStatus('The passage could not be saved.');
    addDeck(presentation, path, false, !addToService);
    if (addToService) {
      changeServiceItems((items) => [...items, { id: newServiceId(), kind: 'presentation', name, path }]);
      setStatus(`Added ${name} to the end of “${serviceRef.current?.service.name || 'the service'}” (and saved it to the library).`);
    } else setStatus(`Saved ${name} to the library.`);
    refreshLibrary();
  };

  /** Open or import files; returns the presentations that now have a file (to add to a service). */
  const addOpened = async (files: OpenedFile[], extra: string[] = []): Promise<Array<{ path: string; name: string }>> => {
    // Imported from PowerPoint, Keynote or a document: check its fonts once it's open.
    if (files.some((f) => f.documentReport)) checkFontsAfterImport.current = true;
    const messages: string[] = [];
    const kept: Array<{ path: string; name: string }> = [];
    let unpacked = 0;
    for (const file of files) {
      const name = fileName(file.path).replace(/\.(pro[56]x?|pptx|ppsx|docx|odt|rtf|txt|text|md|cho|chopro|chordpro|crd|ppt|pps|doc|key|pages|odp)$/i, '');
      if (file.error) {
        messages.push(`Could not open ${name}: ${file.error}`);
        continue;
      }
      try {
        const presentation = parsePresentation(file.bytes);
        if (file.documentReport) {
          const done = await addImportedDocument(presentation, name, file.documentReport);
          messages.push(done.message);
          if (done.path) kept.push({ path: done.path, name: done.name });
          continue;
        }
        const report = file.importReport;
        if (!report) {
          const already = decksRef.current.find((d) => d.path === file.path);
          if (already) setSelectedId(already.deck.id);
          else addDeck(presentation, file.path);
          kept.push({ path: file.path, name: presentation.name || name });
          continue;
        }
        // Converted from ProPresenter 5/6: saved as a new .pro in the library; the original is never touched.
        const saved = await window.vessel.saveFile(serializePresentation(presentation), presentation.name || name);
        addDeck(presentation, saved ?? undefined, !saved);
        if (saved) kept.push({ path: saved, name: presentation.name || name });
        unpacked += file.unpackedMedia ?? 0;
        const notes = [`${report.slides} slides`, `${report.groups} groups`];
        if (report.arrangements) notes.push(`${report.arrangements} arrangements`);
        if (report.backgrounds) notes.push(`${report.backgrounds} backgrounds`);
        if (report.images) notes.push(`${report.images} pictures`);
        const skipped = Object.entries(report.skipped).map(([what, n]) => `${n} ${what.replace(/Element$/, '').toLowerCase()} element(s)`);
        if (skipped.length) notes.push(`not imported yet: ${skipped.join(', ')}`);
        if (report.missingMedia.length) notes.push(`missing media: ${report.missingMedia.slice(0, 3).join(', ')}${report.missingMedia.length > 3 ? '…' : ''}`);
        messages.push(`Imported ${name} (version ${report.version}) into the library: ${notes.join(', ')}.`);
      } catch (err) {
        messages.push(`Could not read ${name}: ${(err as Error).message}`);
      }
    }
    if (unpacked) {
      setMedia(await window.vessel.listMedia());
      messages.push(`${unpacked} media file(s) unpacked to Documents/Vessel/Imported Media and added to the media bin.`);
    }
    messages.push(...extra);
    if (messages.length) setStatus(messages.join('  ·  '));
    return kept;
  };

  /**
   * Files dragged in from Finder or Explorer. Each goes where its kind belongs;
   * dropped on the service at row `serviceAt`, songs are added there too.
   */
  const addDropped = async (paths: string[], serviceAt?: number, mediaFolder?: string | null): Promise<void> => {
    if (!paths.length) return;
    let importOptions = {};
    try {
      importOptions = JSON.parse(localStorage.getItem('vessel.importOptions') ?? '{}') as object;
    } catch {
      // The Import window's last choices, if remembered; the defaults otherwise.
    }
    setStatus(`Opening ${paths.length} file${paths.length === 1 ? '' : 's'}…`);
    const dropped = await window.vessel.openDropped(paths, importOptions, mediaFolder);
    const notes: string[] = [];
    if (dropped.media) {
      // Counted against the bin as it was (with Copy media on, the bin holds the copies' paths).
      const before = new Set(media.map((m) => m.id));
      setMedia(dropped.media);
      const added = dropped.media.filter((m) => !before.has(m.id)).length;
      if (added) notes.push(`Added ${added} media file${added === 1 ? '' : 's'} to the media bin.`);
    }
    for (const b of dropped.bibles) notes.push(`Added ${b.name} (${b.abbreviation}) to the Bible: ${b.verses.toLocaleString()} verse${b.verses === 1 ? '' : 's'}.`);
    if (dropped.bibles.length) setBibleVersion((v) => v + 1);
    notes.push(...dropped.errors.map((e) => `Could not use ${e}`));
    if (dropped.vessel.length) {
      setVesselQueue((q) => [...q, ...dropped.vessel]);
      notes.push(`Opened ${dropped.vessel.map((v) => `“${v.manifest.title}”`).join(', ')}: choose what to add.`);
    }
    if (!notes.length && !dropped.presentations.length && !dropped.playlists.length) notes.push('Those files were already here.');
    const kept = await addOpened(dropped.presentations, notes);
    if (dropped.playlists.length) await importPlaylists(dropped.playlists);
    if (serviceAt !== undefined && kept.length && serviceRef.current) {
      const items: ServiceItem[] = kept.map((k) => ({ id: newServiceId(), kind: 'presentation', name: k.name, path: k.path }));
      changeServiceItems((list) => [...list.slice(0, Math.min(serviceAt, list.length)), ...items, ...list.slice(Math.min(serviceAt, list.length))]);
      setStatus(`Added ${kept.map((k) => `“${k.name}”`).join(', ')} to the service.${notes.length ? `  ·  ${notes.join('  ·  ')}` : ''}`);
    }
    refreshLibrary();
  };

  // ---- Media dragged onto slides -------------------------------------------

  /** The media in a drop as paths in the media bin; files from Finder or Explorer are added to the bin first. */
  const backgroundsFor = async ({ binPath, files }: MediaDrop): Promise<string[]> => {
    if (binPath) return [binPath];
    const dropped = await window.vessel.openDropped(files, {}, null);
    if (dropped.media) setMedia(dropped.media);
    // With "Copy media into Vessel" on, the bin holds a copy: use that.
    return files.map((f) => dropped.mediaPlaced?.[f] ?? f);
  };

  /** A picture or video dropped on a slide becomes its background, words or not. */
  const dropMediaOnSlide = async (slide: SlideView, index: number, drop: MediaDrop): Promise<void> => {
    const [path] = await backgroundsFor(drop);
    const bg = path ? backgroundForPath(path) : null;
    if (!bg) return;
    apply((p) => setSlideBackground(p, slide.cueId, bg));
    setStatus(`${mediaName(path)} is now the background of slide ${index + 1}. ⌘Z / Ctrl+Z undoes it.`);
  };

  /** Pictures or videos dropped in a group's "new slide" space: a slide with no words for each. */
  const dropMediaAsSlides = async (groupId: string | null, drop: MediaDrop, beforeCueId?: string): Promise<void> => {
    const backgrounds = (await backgroundsFor(drop)).map(backgroundForPath).filter((b): b is Background => !!b);
    if (!backgrounds.length) return;
    apply((p) => addMediaSlides(p, groupId, backgrounds, beforeCueId).presentation);
    setStatus(`Added ${backgrounds.length === 1 ? `a slide with ${mediaName(backgrounds[0].path)}` : `${backgrounds.length} slides with pictures and videos`}. ⌘Z / Ctrl+Z undoes it.`);
  };

  // A media bin item being dragged: the "new slide" spaces show while it is.
  const [draggingMedia, setDraggingMedia] = useState(false);
  useEffect(() => {
    const start = (e: DragEvent): void => setDraggingMedia(!!e.dataTransfer?.types.includes(MEDIA_MIME));
    // Later, not during the drop: see the note on files dragged in, below.
    const end = (): void => void setTimeout(() => setDraggingMedia(false), 0);
    window.addEventListener('dragstart', start);
    window.addEventListener('dragend', end);
    window.addEventListener('drop', end, true);
    return () => {
      window.removeEventListener('dragstart', start);
      window.removeEventListener('dragend', end);
      window.removeEventListener('drop', end, true);
    };
  }, []);

  // ---- Vessel files ------------------------------------------------------

  const openVessel = async (): Promise<void> => {
    try {
      const preview = await window.vessel.openVesselFile();
      if (preview) setVesselQueue((q) => [...q, preview]);
    } catch (err) {
      setStatus(`Could not open that Vessel file: ${(err as Error).message}`);
    }
  };

  const shareVessel = async (c: ExportChoice): Promise<void> => {
    setExportVessel(null);
    const service = serviceRef.current?.service;
    const playlists: Service[] = [];
    if (c.kind === 'service' && service) playlists.push(service);
    if (c.kind === 'collection')
      for (const path of c.playlists) {
        const bytes = await window.vessel.readPlaylist(path);
        if (bytes) playlists.push(decodeService(bytes, fileName(path).replace(/\.proPlaylist$/i, '')));
      }
    const chosenThemes = c.kind === 'themes' || c.kind === 'collection' ? themes.custom.filter((t) => c.themes.includes(t.id)) : [];
    setStatus('Saving the Vessel file…');
    // Songs open with changes not saved yet go in as they are now; the rest are read from disk.
    await writeChain.current;
    const songPaths = new Set([...(c.kind === 'collection' ? c.songs : []), ...playlists.flatMap((s) => s.items.flatMap((it) => (it.kind === 'presentation' ? [it.path] : [])))]);
    const edited = decksRef.current
      .filter((d) => d.dirty && d.path && songPaths.has(d.path))
      .map((d) => ({ name: d.deck.name || fileName(d.path!), bytes: serializePresentation(d.presentation), path: d.path }));
    try {
      const saved = await window.vessel.exportVesselFile({
        kind: c.kind,
        title: c.title,
        description: c.description,
        author: c.author,
        presentations: c.kind === 'presentation' && selected ? [{ name: selected.deck.name || 'Untitled', bytes: serializePresentation(selected.presentation), path: selected.path }] : edited,
        presentationPaths: c.kind === 'collection' ? c.songs : [],
        playlists,
        themes: chosenThemes,
        media: c.kind === 'collection' ? c.media : []
      });
      if (!saved) return setStatus('');
      const missing = saved.missing.length ? `  ·  Not found, so not included: ${saved.missing.map(fileName).join(', ')}` : '';
      setStatus(`Saved ${fileName(saved.path)}. Send it to anyone with Vessel; they double-click it to see what’s inside.${missing}`);
    } catch (err) {
      setStatus(`Could not save the Vessel file: ${(err as Error).message}`);
    }
  };

  /** A song as File ▸ Export sees it: open ones as they are now (unsaved edits too), others read from disk. */
  const songForExport = async (path: string | undefined, presentation?: Presentation, arrangementName?: string): Promise<ExportEntry | null> => {
    let p = presentation;
    if (!p && path) {
      const open = decksRef.current.find((d) => d.path === path);
      if (open) p = open.presentation;
      else {
        const file = await window.vessel.readFile(path);
        if (!file) return null;
        p = parsePresentation(file.bytes);
      }
    }
    if (!p) return null;
    const arrangement = arrangementName && p.arrangements.find((a) => a.name === arrangementName);
    if (arrangement) p = selectArrangement(p, uuidOf(arrangement.uuid));
    const info = songInfoOf(p);
    const copyright = !isScripture(p) && hasCopyrightDetails(info) ? copyrightLine(info, settings?.ccliLicence ?? '') : '';
    const deck = presentationToDeck(p, crypto.randomUUID(), path);
    if (!deck.name && path) deck.name = fileName(path);
    return exportSong(deck, copyright);
  };

  const runExport = async (kind: ExportFormat | 'bundle', scope: ExportScope, options: ExportOptions): Promise<void> => {
    setExportScope(null);
    const svc = serviceRef.current?.service;
    try {
      if (kind === 'bundle') {
        if (!svc) return;
        setStatus('Exporting the playlist with its songs and media…');
        await writeChain.current;
        // Songs open with unsaved changes go in as they are now.
        const edited = Object.fromEntries(
          decksRef.current.filter((d) => d.dirty && d.path && svc.items.some((it) => it.kind === 'presentation' && it.path === d.path)).map((d) => [d.path!, serializePresentation(d.presentation)])
        );
        const r = await window.vessel.exportPlaylistBundle(svc, edited);
        if (!r) return setStatus('');
        const missing = r.missing.length ? `  ·  Not found, so not included: ${r.missing.join(', ')}` : '';
        return setStatus(`Exported ${fileName(r.path)} with ${r.files} song and media file${r.files === 1 ? '' : 's'}.${missing}`);
      }
      const entries: ExportEntry[] = [];
      let skipped = 0;
      if (scope === 'presentation' && selected) {
        const song = await songForExport(selected.path, selected.presentation);
        if (song) entries.push(song);
      } else if (svc) {
        for (const it of svc.items) {
          if (it.kind === 'header') entries.push({ kind: 'header', name: it.name });
          else {
            const song = await songForExport(it.path, undefined, it.arrangementName);
            if (song) entries.push(song);
            else skipped++;
          }
        }
      }
      if (!entries.some((e) => e.kind === 'song')) return setStatus('There’s nothing to export yet.');
      const first = entries.find((e) => e.kind === 'song')?.slides[0]?.layout;
      const title = scope === 'presentation' ? (selected?.deck.name || 'Untitled') : (svc?.name ?? 'Service');
      setStatus(kind === 'images' ? 'Making the pictures…' : 'Exporting…');
      const r = await window.vessel.exportDocument({
        format: kind,
        title,
        entries,
        options,
        width: first?.width ?? settings?.slideSize?.width ?? 1920,
        height: first?.height ?? settings?.slideSize?.height ?? 1080
      });
      if (!r) return setStatus('');
      const notFound = skipped ? `  ·  ${skipped} song${skipped === 1 ? ' wasn’t' : 's weren’t'} found on this computer.` : '';
      setStatus(`${kind === 'images' ? `Saved ${r.files} picture${r.files === 1 ? '' : 's'} in` : 'Saved'} ${r.path.split(/[\\/]/).pop()}.${notFound}`);
    } catch (err) {
      setStatus(`Could not export: ${(err as Error).message}`);
    }
  };

  const closeVesselPreview = (): void => setVesselQueue((q) => q.slice(1));

  const addFromVessel = async (choice: VesselChoice): Promise<void> => {
    closeVesselPreview();
    setStatus('Adding…');
    try {
      const r = await window.vessel.addFromVesselFile(choice);
      const parts = [
        r.presentations && `${r.presentations} song${r.presentations === 1 ? '' : 's'} (in the library folder “${fileName(r.folder)}”)`,
        r.playlists && `${r.playlists} service playlist${r.playlists === 1 ? '' : 's'}`,
        r.themes && `${r.themes} theme${r.themes === 1 ? '' : 's'}`,
        r.media && `${r.media} media file${r.media === 1 ? '' : 's'}`
      ].filter(Boolean);
      const skipped = r.skipped ? `  ·  ${r.skipped} already here, so left as they were.` : '';
      setStatus(parts.length ? `Added ${parts.join(', ')}.${skipped}` : `Nothing new to add.${skipped}`);
      if (r.themes) setThemes(await window.vessel.loadThemes());
      if (r.media) {
        setMedia(await window.vessel.listMedia());
        setMediaFolders(await window.vessel.listMediaFolders());
      }
      refreshLibrary();
      if (r.playlist) await selectPlaylist(r.playlist);
    } catch (err) {
      setStatus(`Could not add from the Vessel file: ${(err as Error).message}`);
    }
  };

  // Files double-clicked in Finder or Explorer while Vessel is open (or that started it).
  const openExternal = useRef<(paths: string[]) => void>(() => undefined);
  openExternal.current = (paths) => void addDropped(paths);
  useEffect(() => window.vessel.onOpenFiles((paths) => openExternal.current(paths)), []);

  // ---- Service playlists -------------------------------------------------

  /** Open every song in a service in the background, so moving between songs is instant. */
  const preload = useCallback(
    (items: ServiceItem[]) => {
      void (async () => {
        for (const it of items) if (it.kind === 'presentation') await openPath(it.path, { select: false, arrangementName: it.arrangementName });
      })();
    },
    [openPath]
  );

  const showService = (next: OpenService | null): void => {
    serviceRef.current = next;
    setService(next);
  };

  const selectPlaylist = useCallback(
    async (path: string | null) => {
      setCurrentRow(null);
      setLiveRow(null);
      if (!path) {
        showService(null);
        setSettings(await window.vessel.updateSettings({ lastPlaylist: undefined }));
        return;
      }
      const bytes = await window.vessel.readPlaylist(path);
      if (!bytes) {
        setStatus('That playlist could not be opened.');
        return;
      }
      const loaded = decodeService(bytes, fileName(path).replace(/\.proPlaylist$/i, ''));
      showService({ key: crypto.randomUUID(), path, service: loaded });
      setSettings(await window.vessel.updateSettings({ lastPlaylist: path }));
      preload(loaded.items);
    },
    [preload]
  );

  /** Write the current playlist; a new one gets its file the first time it has something in it. */
  const persistService = async (): Promise<void> => {
    const latest = serviceRef.current;
    if (!latest) return;
    if (latest.path !== null) {
      await window.vessel.writePlaylist(encodeService(latest.service), latest.service.name, latest.path);
      return;
    }
    if (latest.service.items.length === 0) return;
    const path = await window.vessel.writePlaylist(encodeService(latest.service), latest.service.name);
    const now = serviceRef.current;
    if (now && now.key === latest.key && now.path === null) {
      showService({ ...now, path });
      // Edits made while the file was being created.
      if (now.service !== latest.service) await window.vessel.writePlaylist(encodeService(now.service), now.service.name, path);
    }
    setPlaylistFiles(await window.vessel.listPlaylists());
    setSettings(await window.vessel.updateSettings({ lastPlaylist: path }));
  };

  const saveService = (next: OpenService): void => {
    showService(next);
    writeChain.current = writeChain.current.then(persistService).catch((err: Error) => setStatus(`Could not save the playlist: ${err.message}`));
  };

  /** Start a new, unsaved playlist; it is written once something is added to it. */
  const newPlaylist = (name: string): void => {
    setCurrentRow(null);
    setLiveRow(null);
    showService({ key: crypto.randomUUID(), path: null, service: { name, items: [] } });
  };

  const changeServiceItems = (change: (items: ServiceItem[]) => ServiceItem[]): void => {
    const service = serviceRef.current;
    if (!service) return;
    const items = change(service.service.items);
    const movedLive = liveRow !== null ? items.findIndex((it) => it.id === service.service.items[liveRow]?.id) : -1;
    const movedCurrent = currentRow !== null ? items.findIndex((it) => it.id === service.service.items[currentRow]?.id) : -1;
    setLiveRow(movedLive >= 0 ? movedLive : null);
    setCurrentRow(movedCurrent >= 0 ? movedCurrent : null);
    saveService({ ...service, service: { ...service.service, items } });
    preload(items);
  };

  const renameService = async (name: string): Promise<void> => {
    const service = serviceRef.current;
    if (!service) return;
    if (service.path === null) return showService({ ...service, service: { ...service.service, name } });
    await writeChain.current;
    const path = await window.vessel.renamePlaylist(service.path, name);
    saveService({ ...service, path, service: { ...service.service, name } });
    setSettings(await window.vessel.updateSettings({ lastPlaylist: path }));
    setPlaylistFiles(await window.vessel.listPlaylists());
  };

  /** Save As: a copy of the playlist under a new name, which becomes the open one. */
  const duplicateService = async (name: string): Promise<void> => {
    const service = serviceRef.current;
    if (!service) return;
    await writeChain.current;
    const copy: Service = { ...service.service, name, items: service.service.items.map((it) => ({ ...it, id: newServiceId() })) };
    const path = await window.vessel.writePlaylist(encodeService(copy), name);
    setPlaylistFiles(await window.vessel.listPlaylists());
    await selectPlaylist(path);
    setStatus(`Made a copy: “${name}”.`);
  };

  const deleteService = async (): Promise<void> => {
    const service = serviceRef.current;
    if (!service) return;
    if (service.path === null) {
      // Never saved: nothing on disk to remove.
      if (service.service.items.length === 0 || confirm(`Discard the new playlist “${service.service.name}”?`)) await selectPlaylist(null);
      return;
    }
    if (!confirm(`Move the playlist “${service.service.name}” to the Trash? The songs stay in the library.`)) return;
    await writeChain.current;
    await window.vessel.trashPlaylist(service.path);
    await selectPlaylist(null);
    setPlaylistFiles(await window.vessel.listPlaylists());
  };

  const openRow = (row: number): void => {
    const item = service?.service.items[row];
    if (item?.kind !== 'presentation') return;
    void openPath(item.path, { arrangementName: item.arrangementName }).then((d) => d && setCurrentRow(row));
  };

  /** Open a service row's song and put its first slide on screen. */
  const goLiveRow = async (row: number): Promise<void> => {
    const item = serviceRef.current?.service.items[row];
    if (item?.kind !== 'presentation') return;
    const d = await openPath(item.path, { arrangementName: item.arrangementName });
    if (!d) return;
    setCurrentRow(row);
    clearedMedia.current = null;
    goLiveDeck(d.deck, 0, row);
  };

  /** Copy a library song to a new file ("Name copy"). */
  const duplicateSong = async (path: string): Promise<void> => {
    const file = await window.vessel.readFile(path);
    if (!file) return setStatus('That song could not be read.');
    const copy = parsePresentation(file.bytes);
    copy.uuid = { $typeName: 'vessel.format.UUID', string: crypto.randomUUID().toUpperCase() };
    copy.name = `${copy.name || fileName(path)} copy`;
    const saved = await window.vessel.saveFile(serializePresentation(copy), copy.name);
    if (saved) {
      refreshLibrary();
      setStatus(`Made “${copy.name}”.`);
    }
  };

  /** Move a library song to the Trash, closing it if it's open. */
  const trashSong = async (path: string): Promise<void> => {
    const open = decksRef.current.find((d) => d.path === path);
    const name = open?.deck.name || fileName(path);
    const warning = open?.dirty ? ' It has unsaved changes, which will be lost.' : '';
    if (!confirm(`Move “${name}” to the Trash?${warning}`)) return;
    if (!(await window.vessel.trashSong(path))) return setStatus('Only songs in your library folders can be moved to the Trash from here.');
    if (open) {
      setDecks((prev) => prev.filter((d) => d.path !== path));
      if (selectedId === open.deck.id) setSelectedId(null);
      if (liveSlide?.deckId === open.deck.id) setLiveSlide(null);
    }
    refreshLibrary();
    setStatus(`Moved “${name}” to the Trash.`);
  };

  /**
   * A song or folder moved or renamed in the library: open songs and the
   * service follow it to its new place.
   */
  const relocateInLibrary = (from: string, to: string): void => {
    if (from === to) return refreshLibrary();
    const moved = (p: string | undefined): string | undefined =>
      p === from ? to : p && (p.startsWith(from + '/') || p.startsWith(from + '\\')) ? to + p.slice(from.length) : p;
    setDecks((prev) => prev.map((d) => (d.path && moved(d.path) !== d.path ? { ...d, path: moved(d.path) } : d)));
    if (serviceRef.current?.service.items.some((it) => it.kind === 'presentation' && moved(it.path) !== it.path))
      changeServiceItems((items) => items.map((it) => (it.kind === 'presentation' && moved(it.path) !== it.path ? { ...it, path: moved(it.path)! } : it)));
    refreshLibrary();
  };

  /** File ▸ Open Playlist. */
  const openPlaylist = async (): Promise<void> => importPlaylists(await window.vessel.openFiles('playlist'));

  /** ProPresenter playlists (the Library file or a .proPlaylist) become Vessel service playlists. */
  const importPlaylists = async (files: OpenedFile[]): Promise<void> => {
    let first: string | null = null;
    let count = 0;
    for (const file of files) {
      try {
        for (const view of playlistViews(parsePlaylistFile(file.bytes).document)) {
          const items: ServiceItem[] = view.entries.flatMap((e): ServiceItem[] =>
            e.kind === 'header'
              ? [{ id: newServiceId(), kind: 'header', name: e.name, color: '#5b6476' }]
              : e.kind === 'presentation' && e.documentPath
                ? [{ id: newServiceId(), kind: 'presentation', name: e.name, path: e.documentPath, arrangementName: e.arrangementName }]
                : []
          );
          const name = view.name.split(' / ').pop() || 'Imported playlist';
          const path = await window.vessel.writePlaylist(encodeService({ name, items }), name);
          first ??= path;
          count++;
        }
      } catch (err) {
        setStatus(`Could not read playlist: ${(err as Error).message}`);
      }
    }
    if (first) {
      setPlaylistFiles(await window.vessel.listPlaylists());
      await selectPlaylist(first);
      setStatus(`Imported ${count} playlist(s) as service playlists.`);
      // A playlist with media brings songs and media in with it.
      refreshLibrary();
      setMedia(await window.vessel.listMedia());
      setMediaFolders(await window.vessel.listMediaFolders());
    }
  };

  const createSong = async (name: string, lyrics: string, keepChords = false): Promise<void> => {
    setShowNewSong(false);
    // A pasted chord sheet: chords go onto the words they're over (kept for the band), or are taken out.
    // Pasted chord sheets usually label sections "Verse 1:" too; tidying makes those groups.
    const words = hasChords(lyrics) ? tidyLyrics(lyrics, keepChords).text : lyrics;
    // No words yet: one empty slide, opened in Edit to type into.
    const sections = parseLyrics(words);
    const blank = sections.length === 0;
    let presentation = applyTheme(sized(createPresentation(name, blank ? [{ group: 'Slides', slides: [''] }] : sections)), findTheme(themes, themes.defaultId));
    const key = guessKey(sections.flatMap((s) => s.slides.flatMap((t) => splitInline(t).chords.map((c) => c.chord))));
    if (key) presentation = setSongKey(presentation, { written: key, play: key });
    const path = await window.vessel.saveFile(serializePresentation(presentation), name);
    const loaded = addDeck(presentation, path ?? undefined, !path);
    if (path) setStatus(`Saved “${name}” to the library.`);
    if (blank) {
      setMode('edit');
      setFocusCue(loaded.deck.groups[0]?.slides[0]?.cueId ?? null);
    }
  };

  /**
   * A Planning Center plan becomes a service playlist: songs already in the
   * library are used as they are, others are made from Planning Center's
   * lyrics (with their song details), and headers stay headers.
   */
  const importPlan = async ({ plan, items, otherAsHeadings }: PcoImport): Promise<void> => {
    const service: ServiceItem[] = [];
    let found = 0;
    let made = 0;
    const missing: string[] = [];
    let known = library;
    for (const it of items) {
      if (it.kind === 'header' || (it.kind === 'other' && otherAsHeadings)) {
        if (it.title) service.push({ id: newServiceId(), kind: 'header', name: it.title, color: '#5b6476' });
        continue;
      }
      if (it.kind !== 'song' || !it.song) continue;
      const match = findLibrarySong(it, known);
      const arrangementName = it.song.arrangement || undefined;
      if (match) {
        found++;
        service.push({ id: newServiceId(), kind: 'presentation', name: match.name, path: match.path, arrangementName });
        continue;
      }
      if (!it.song.lyrics.trim()) {
        missing.push(it.song.title);
        continue;
      }
      const name = it.song.title;
      let presentation = applyLyrics(sized(createPresentation(name, [])), lyricsToSongText(it.song.lyrics, it.song.sequence));
      const { year, publisher } = parseCopyright(it.song.copyright);
      presentation = withSongInfo(presentation, { title: name, authors: it.song.author, publisher, year, songNumber: it.song.ccli, display: false });
      presentation = applyTheme(presentation, findTheme(themes, themes.defaultId));
      const path = await window.vessel.saveFile(serializePresentation(presentation), name);
      if (!path) continue;
      made++;
      // A song that comes twice in the plan is only made once.
      known = [...known, { path, name, modified: Date.now(), slides: presentation.cues.length, search: name.toLowerCase() }];
      service.push({ id: newServiceId(), kind: 'presentation', name, path });
    }
    const name = planName(plan);
    const path = await window.vessel.writePlaylist(encodeService({ name, items: service }), name);
    setPlaylistFiles(await window.vessel.listPlaylists());
    refreshLibrary();
    await selectPlaylist(path);
    setStatus(
      `Made the service playlist “${name}”: ${found} song${found === 1 ? '' : 's'} from your library${made ? `, ${made} new from Planning Center` : ''}.${
        missing.length ? ` Left out (no lyrics in Planning Center): ${missing.join(', ')}.` : ''
      }`
    );
  };

  /**
   * The practice song: made the first time it's asked for (Help, ⌘K or the tour),
   * then opened from the library like any song, and deleted like one too.
   */
  const openPracticeSong = async (): Promise<LoadedDeck | null> => {
    const open = decksRef.current.find((d) => d.deck.name === PRACTICE_SONG);
    if (open) {
      setSelectedId(open.deck.id);
      return open;
    }
    const existing = library.find((l) => l.name === PRACTICE_SONG);
    if (existing) return openPath(existing.path);
    const presentation = applyTheme(sized(createPresentation(PRACTICE_SONG, parseLyrics(PRACTICE_LYRICS))), findTheme(themes, themes.defaultId));
    const path = await window.vessel.saveFile(serializePresentation(presentation), PRACTICE_SONG);
    const deck = addDeck(presentation, path ?? undefined, !path);
    refreshLibrary();
    setStatus('Added the practice song to your library. Try anything with it; when you’re done, right-click it in the library ▸ Move to Trash.');
    return deck;
  };

  /** Help ▸ Add the Sample Songs and Media: set them up (again), then show what came in. */
  const addSamples = async (): Promise<void> => {
    const r = await window.vessel.installSamples();
    refreshLibrary();
    setMedia(await window.vessel.listMedia());
    setMediaFolders(await window.vessel.listMediaFolders());
    setSettings(await window.vessel.getSettings());
    if (r.bible) setBibleVersion((v) => v + 1);
    if (r.playlist) await selectPlaylist(r.playlist);
    setStatus(
      r.songs || r.media || r.bible
        ? `Added the samples: ${r.songs} presentations, ${r.media} backgrounds and audio files${r.bible ? ', and the World English Bible' : ''}. The songs are in the library’s Samples folder.`
        : 'The samples are already here: the Sample Sunday Service, and the songs in the library’s Samples folder.'
    );
  };

  const changeThemes = (lib: ThemeLibrary): void => {
    setThemes(lib);
    void window.vessel.saveThemes(lib);
  };

  const applyThemeToSelected = (theme: Theme): void => {
    apply((p) => applyTheme(p, theme));
    setStatus(`Applied the “${theme.name}” theme to ${selected?.deck.name || 'the presentation'}. Undo with ⌘Z / Ctrl+Z.`);
    setShowThemes(false);
  };

  /** Ask for a folder, look there for the missing media by name, and point everything at what's found. */
  const findMissing = async (paths: string[] = missing): Promise<void> => {
    if (!paths.length) return;
    const result = await window.vessel.findMovedMedia(paths);
    if (!result) return;
    setMedia(result.items);
    const moves = result.found;
    const moved = Object.keys(moves);
    if (moved.length) {
      // Each changed presentation gets an undo step and needs saving like any edit.
      setDecks((prev) =>
        prev.map((d) =>
          usesAny(d.presentation, moved) ? { ...withPresentation(d, relinkMedia(d.presentation, moves)), past: [...d.past, d.presentation].slice(-HISTORY_LIMIT), future: [] } : d
        )
      );
      const bg = liveRef.current.background;
      if (bg && moves[bg.path]) pushLive({ background: { ...bg, path: moves[bg.path] } });
      setMissing((prev) => prev.filter((p) => !moves[p]));
    }
    const folder = fileName(result.folder);
    const n = paths.length;
    setStatus(
      moved.length === n
        ? `Found ${n === 1 ? 'the missing file' : `all ${n} missing files`} in ${folder}.`
        : moved.length
          ? `Found ${moved.length} of ${n} missing files in ${folder}. Try another folder for the rest.`
          : `None of the missing files are in ${folder} or the folders inside it.`
    );
  };

  /** A short notice at the top of the window (Saved, and so on) that fades by itself. */
  const [toast, setToast] = useState<{ text: string; tone: 'ok' | 'info' | 'error'; key: number } | null>(null);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.tone === 'error' ? 5000 : 2200);
    return () => clearTimeout(t);
  }, [toast]);
  /** The Save button shows a tick for a moment after saving. */
  const [justSaved, setJustSaved] = useState(false);
  useEffect(() => {
    if (!justSaved) return;
    const t = setTimeout(() => setJustSaved(false), 1600);
    return () => clearTimeout(t);
  }, [justSaved]);

  const save = async (): Promise<void> => {
    if (!selected) return;
    const name = selected.deck.name || 'Untitled';
    // Nothing new to write: autosave already has it (or it was never changed).
    if (!selected.dirty && selected.path) {
      setJustSaved(true);
      setToast({ text: settings?.autosave !== false ? `“${name}” is saved. Vessel saves your changes as you go.` : `“${name}” has no unsaved changes.`, tone: 'info', key: Date.now() });
      return;
    }
    let path: string | null;
    try {
      path = await window.vessel.saveFile(serializePresentation(selected.presentation), selected.deck.name, selected.path);
    } catch (err) {
      setToast({ text: `Couldn’t save “${name}”: ${(err as Error).message.replace(/^.*Error: /, '')}`, tone: 'error', key: Date.now() });
      return;
    }
    if (!path) return;
    setDecks((prev) => prev.map((d) => (d.deck.id === selected.deck.id ? { ...d, path, dirty: false, deck: { ...d.deck, sourcePath: path } } : d)));
    setStatus(`Saved ${fileName(path)}`);
    setJustSaved(true);
    setToast({ text: selected.path ? `Saved “${name}”` : `Saved “${name}” to the library`, tone: 'ok', key: Date.now() });
  };

  // Autosave (Preferences ▸ General): a moment after the last edit, write each
  // changed presentation back to its own .pro file. Writes run one at a time.
  const autosave = settings?.autosave !== false;
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    if (!autosave) return;
    const due = decks.filter((d) => d.dirty && d.path && /\.pro$/i.test(d.path));
    if (!due.length) return;
    const timer = setTimeout(() => {
      for (const d of due) {
        const { presentation, path } = d;
        saveChain.current = saveChain.current.then(async () => {
          try {
            await window.vessel.saveFile(serializePresentation(presentation), d.deck.name, path);
          } catch (err) {
            setStatus(`Couldn’t save ${d.deck.name || fileName(path!)} automatically: ${(err as Error).message}`);
            return;
          }
          // Still unsaved if it changed again while this was being written.
          setDecks((prev) => prev.map((x) => (x.deck.id === d.deck.id && x.presentation === presentation ? { ...x, dirty: false } : x)));
        });
      }
    }, 1500);
    return () => clearTimeout(timer);
  }, [decks, autosave]);

  /** The next/previous song row in the service from `row`, skipping headers. */
  const neighbourRow = useCallback(
    (row: number | null, dir: 1 | -1): number | null => {
      if (!service || row === null) return null;
      for (let i = row + dir; i >= 0 && i < service.service.items.length; i += dir) if (service.service.items[i].kind === 'presentation') return i;
      return null;
    },
    [service]
  );

  /** What the stage shows as "Next": the next slide, or the first slide of the next song. */
  const nextForStage = useCallback(
    (deck: Deck, index: number, row: number | null, build = 0): StageSlide | null => {
      // A slideshow's next is its next click, or the next slide as it starts.
      const click = deck.slideshow ? nextClick(deck, { index, build }) : null;
      if (click) return stageSlide(deck.slides[click.index], deck, click.build);
      const following = nextEnabled(deck, index, 1);
      if (following >= 0) return stageSlide(deck.slides[following], deck);
      const nextRow = neighbourRow(row, 1);
      const item = nextRow !== null ? service?.service.items[nextRow] : undefined;
      const nextDeck = item?.kind === 'presentation' ? decksRef.current.find((d) => d.path === item.path)?.deck : undefined;
      const first = stageSlide(nextDeck?.slides[nextDeck ? nextEnabled(nextDeck, -1, 1) : -1], nextDeck);
      return first && nextDeck ? { ...first, groupName: `${nextDeck.name}${first.groupName ? ` · ${first.groupName}` : ''}` } : null;
    },
    [neighbourRow, service]
  );

  // ---- CCLI: the copyright line and the usage log ------------------------

  const ccli = useRef({ settings: settings, output: outputDisplay });
  ccli.current = { settings, output: outputDisplay };
  /** Songs already noted today, so the log isn't asked again for every slide. */
  const loggedToday = useRef(new Set<string>());

  /** The copyright line for slide `index` of a presentation, when it should show. */
  const copyrightFor = (presentation: Presentation | undefined, index: number, count: number): string | undefined => {
    const s = ccli.current.settings;
    if (!presentation || isScripture(presentation) || !showsCopyright(s?.ccliCopyright ?? 'off', index, count)) return undefined;
    const info = songInfoOf(presentation);
    return info.display && hasCopyrightDetails(info) ? copyrightLine(info, s?.ccliLicence ?? '') : undefined;
  };

  /** Note a song in the CCLI log: once a day, only when the audience can see it, never scripture. */
  const logShown = (loaded: LoadedDeck | undefined): void => {
    if (!loaded || ccli.current.output === null || isScripture(loaded.presentation) || loaded.deck.id === scriptureDeck.current) return;
    if (!loaded.deck.slides.some((s) => s.text.trim())) return;
    const info = songInfoOf(loaded.presentation);
    const entry = { date: localDate(), title: info.title || loaded.deck.name || 'Untitled', songNumber: info.songNumber, authors: info.authors, publisher: info.publisher, ...(loaded.path ? { path: loaded.path } : {}) };
    const key = usageKey(entry);
    if (loggedToday.current.has(key)) return;
    loggedToday.current.add(key);
    void window.vessel.logSongUsage(entry);
  };

  const goLiveDeck = useCallback(
    /** `build`: clicks already made on a slideshow slide (Back lands on the previous slide with all of them). */
    (deck: Deck, index: number, row: number | null, build = 0) => {
      const slide = deck.slides[index];
      if (!slide) return;
      const loaded = decksRef.current.find((d) => d.deck.id === deck.id);
      const copyright = copyrightFor(loaded?.presentation, index, deck.slides.length);
      logShown(loaded);
      setLiveSlide({ deckId: deck.id, index, build });
      setLiveRow(row);
      // A slide without its own background keeps whatever is showing; one with
      // its own shows it, unless the operator just cleared that same media.
      pushLive((prev) => {
        const next = backgroundForSlide(slide.background, prev.background, clearedMedia.current);
        clearedMedia.current = next.cleared;
        return { text: slide.text, layout: slide.layout, build, cleared: false, blackout: false, background: next.background, copyright, logo: null };
      });
      pushStage({ current: stageSlide(slide, deck, build), next: nextForStage(deck, index, row, build) });
    },
    [pushLive, pushStage, nextForStage]
  );

  /** Row in the service for a deck: the one it was opened from, else its first appearance. */
  const rowOfDeck = useCallback(
    (deck: Deck): number | null => {
      if (!service) return null;
      const items = service.service.items;
      const path = decksRef.current.find((d) => d.deck.id === deck.id)?.path;
      for (const r of [liveRow, currentRow]) if (r !== null && items[r]?.kind === 'presentation' && (items[r] as { path: string }).path === path) return r;
      const i = items.findIndex((it) => it.kind === 'presentation' && it.path === path);
      return i >= 0 ? i : null;
    },
    [service, liveRow, currentRow]
  );

  const goLive = useCallback(
    (deckId: string, index: number) => {
      const deck = decksRef.current.find((d) => d.deck.id === deckId)?.deck;
      if (deck) goLiveDeck(deck, index, rowOfDeck(deck));
    },
    [goLiveDeck, rowOfDeck]
  );

  /** A slide the operator chose (clicked, picked from a menu, tapped on the remote): its media shows even if just cleared. */
  const goLiveChosen = useCallback(
    (deckId: string, index: number) => {
      clearedMedia.current = null;
      goLive(deckId, index);
    },
    [goLive]
  );

  /** Step through slides, rolling into the next or previous song of the service at the ends. */
  const step = useCallback(
    async (dir: 1 | -1) => {
      // Next/previous act on the presentation you're looking at; if it isn't on
      // screen yet, either key starts it from its first slide.
      const deckId = selectedId ?? liveSlide?.deckId;
      const deck = decksRef.current.find((d) => d.deck.id === deckId)?.deck;
      if (!deck) return;
      const current = liveSlide?.deckId === deck.id ? liveSlide.index : -1;
      // A slideshow goes click by click before it moves to another slide.
      if (deck.slideshow && current >= 0) {
        const to = dir === 1 ? nextClick(deck, { index: current, build: liveSlide!.build }) : previousClick(deck, { index: current, build: liveSlide!.build });
        if (to) return goLiveDeck(deck, to.index, rowOfDeck(deck), to.build);
      }
      // Turned-off slides are passed over.
      const target = current === -1 ? nextEnabled(deck, -1, 1) : nextEnabled(deck, current, dir);
      if (target >= 0) return goLiveDeck(deck, target, rowOfDeck(deck));
      const row = neighbourRow(liveSlide?.deckId === deck.id ? (liveRow ?? rowOfDeck(deck)) : currentRow, dir);
      const item = row !== null ? service?.service.items[row] : undefined;
      if (item?.kind !== 'presentation') return;
      const next = await openPath(item.path, { arrangementName: item.arrangementName });
      const index = next ? nextEnabled(next.deck, dir === 1 ? -1 : next.deck.slides.length, dir) : -1;
      if (!next || index < 0) return;
      setCurrentRow(row);
      // Back into a slideshow lands on its last slide with every click made.
      goLiveDeck(next.deck, index, row, dir === -1 ? stepsOf(next.deck.slides[index]) : 0);
    },
    [liveSlide, selectedId, liveRow, currentRow, goLiveDeck, rowOfDeck, neighbourRow, service, openPath]
  );

  // ---- Video sound on the output -------------------------------------------

  const [videoSound, setVideoSound] = useState<{ volume: number; muted: boolean }>(() => {
    try {
      return { volume: 1, muted: false, ...(JSON.parse(localStorage.getItem('vessel.videoSound') ?? '{}') as object) };
    } catch {
      return { volume: 1, muted: false };
    }
  });
  useEffect(() => {
    pushLive({ videoVolume: videoSound.volume, videoMuted: videoSound.muted });
    try {
      localStorage.setItem('vessel.videoSound', JSON.stringify(videoSound));
    } catch {
      // Not remembered; it applies now.
    }
  }, [videoSound, pushLive]);
  // Preferences ▸ Audio and video: where sound goes, its level and delay, for the output's videos too.
  useEffect(() => {
    pushLive({ audioOutputId: settings?.audioOutputId ?? '', audioLevel: settings?.audioLevel ?? 1, audioDelayMs: settings?.audioDelayMs ?? 0 });
  }, [settings?.audioOutputId, settings?.audioLevel, settings?.audioDelayMs, pushLive]);
  // Preferences ▸ Groups and Media: colours and keys for groups, and how new backgrounds behave.
  useEffect(() => {
    setGroupDefinitions(settings?.groups);
    setBackgroundDefaults({ scale: settings?.mediaScale, videoLoop: settings?.videoLoop });
  }, [settings?.groups, settings?.mediaScale, settings?.videoLoop]);

  // Videos set to Always mute in the media bin stay silent wherever they're used.
  useEffect(() => {
    pushLive({ silentVideos: media.filter((m) => m.kind === 'video' && m.muted).map((m) => m.path) });
  }, [media, pushLive]);
  // Backgrounds' looks (media bin ▸ Adjust look) go wherever they're drawn: thumbnails here, the screens with the live state.
  const mediaLooks = useMemo(() => Object.fromEntries(media.flatMap((m) => (m.look ? [[m.path, m.look]] : []))), [media]);
  useEffect(() => {
    showMediaLooks(mediaLooks);
    pushLive({ mediaLooks });
  }, [mediaLooks, pushLive]);
  /** What the audience sees, at a glance, on the Live preview. */
  const onAir: { state: 'practice' | 'off' | 'black' | 'logo' | 'clear' | 'live'; label: string } =
    live.practice
      ? { state: 'practice', label: 'Practice · audience sees black' }
      : outputDisplay === null
      ? { state: 'off', label: 'Output off · preview only' }
      : live.blackout
        ? { state: 'black', label: 'Black screen' }
        : live.logo
          ? { state: 'logo', label: 'Logo' }
          : live.cleared && !live.background && !live.message && !live.lowerThird
            ? { state: 'clear', label: 'Clear' }
            : { state: 'live', label: 'Live' };
  /** The audience sees something, black included (practice doesn't count): the Update button waits till it's all cleared. */
  const showingSomething = !live.practice && (live.blackout || !!live.logo || !(live.cleared && !live.background && !live.message && !live.lowerThird));
  /** The presentation the live slide comes from (its key can be changed from the Live panel's Stage section). */
  const liveDeck = liveSlide ? decks.find((d) => d.deck.id === liveSlide.deckId) : undefined;
  const liveVideo = live.background?.kind === 'video' ? live.background : null;
  const liveVideoItem = liveVideo ? media.find((m) => m.path === liveVideo.path) : undefined;

  // ---- Slide timers (announcement loops) ----------------------------------

  /** When the slide on screen moves on by itself, and whether the operator has paused that. */
  const [advanceAt, setAdvanceAt] = useState<{ at: number; seconds: number; to: SlideAdvance['to'] } | null>(null);
  const [timerPaused, setTimerPaused] = useState(false);
  /** The Custom time window: for the whole presentation, or one slide. */
  const [askTimer, setAskTimer] = useState<
    { kind: 'deck'; seconds?: number; loop: boolean } | { kind: 'slide'; cueId: string; seconds?: number; to: SlideAdvance['to'] } | null
  >(null);
  const [, setTick] = useState(0);

  /** The slide a timer moves to from `index`, skipping turned-off slides; -1 for none. */
  const timerTarget = (deck: Deck, index: number, to: SlideAdvance['to']): number => {
    if (to === 'next') return nextEnabled(deck, index, 1);
    if (to === 'first') return nextEnabled(deck, -1, 1);
    if (to === 'random') {
      const others = deck.slides.map((_s, i) => i).filter((i) => i !== index && deck.slides[i].enabled);
      return others.length ? others[Math.floor(Math.random() * others.length)] : -1;
    }
    return deck.slides.findIndex((s) => s.cueId === to.cueId && s.enabled);
  };

  const advanceNow = useRef<() => void>(() => undefined);
  advanceNow.current = () => {
    // Cleared text stays cleared; clicking a slide starts things again.
    if (!liveSlide || liveRef.current.cleared) return setAdvanceAt(null);
    const deck = decksRef.current.find((d) => d.deck.id === liveSlide.deckId)?.deck;
    const advance = deck?.slides[liveSlide.index]?.advance;
    if (!deck || !advance) return;
    const target = timerTarget(deck, liveSlide.index, advance.to);
    if (target >= 0) goLiveDeck(deck, target, liveRow);
    else setAdvanceAt(null);
  };

  // Each time a slide goes on screen (even the same one again), its timer starts afresh.
  useEffect(() => {
    setAdvanceAt(null);
    if (!liveSlide || timerPaused) return;
    const advance = decksRef.current.find((d) => d.deck.id === liveSlide.deckId)?.deck.slides[liveSlide.index]?.advance;
    if (!advance) return;
    setAdvanceAt({ at: Date.now() + advance.seconds * 1000, seconds: advance.seconds, to: advance.to });
    const timer = setTimeout(() => advanceNow.current(), advance.seconds * 1000);
    return () => clearTimeout(timer);
  }, [liveSlide, timerPaused]);

  /** "Loop · 8s", "Once · 8s", "Some slides timed", or null when no slide has a timer. */
  const deckTimer = (deck: Deck): string | null => {
    const timed = deck.slides.filter((s) => s.advance);
    if (!timed.length) return null;
    const seconds = new Set(timed.map((s) => s.advance!.seconds));
    const last = deck.slides[deck.slides.length - 1];
    const loops = last?.advance?.to === 'first';
    const everyButLast = deck.slides.slice(0, -1).every((s) => s.advance?.to === 'next');
    if (seconds.size === 1 && everyButLast && (loops || !last?.advance)) return `${loops ? 'Loop' : 'Once'} · ${formatSeconds([...seconds][0])}`;
    return 'Some slides timed';
  };

  const timerMenu = async (): Promise<void> => {
    if (!selected) return;
    const current = deckTimer(selected.deck);
    const choices = TIMER_SECONDS.map((s) => ({ s, label: formatSeconds(s, true) }));
    const choice = await window.vessel.showMenu([
      { label: 'Loop: each slide moves on, then back to the first', submenu: choices.map((c) => ({ id: `loop:${c.s}`, label: `Every ${c.label}`, checked: current === `Loop · ${formatSeconds(c.s)}` })) },
      { label: 'Play through once, stopping on the last slide', submenu: choices.map((c) => ({ id: `once:${c.s}`, label: `Every ${c.label}`, checked: current === `Once · ${formatSeconds(c.s)}` })) },
      { id: 'custom', label: 'Custom time…' },
      { type: 'separator' },
      { id: 'off', label: 'No timers (move on by hand)', enabled: !!current }
    ]);
    if (!choice) return;
    if (choice === 'custom') {
      const timed = selected.deck.slides.find((s) => s.advance);
      return setAskTimer({ kind: 'deck', seconds: timed?.advance?.seconds, loop: !current?.startsWith('Once') });
    }
    const [kind, value] = choice.split(':');
    if (kind === 'off') {
      apply((p) => setPresentationTimer(p, null));
      return setStatus('Timers removed. Save to keep the change.');
    }
    const seconds = Number(value);
    apply((p) => setPresentationTimer(p, seconds, kind === 'loop'));
    setStatus(
      `${kind === 'loop' ? 'Looping' : 'Playing through once'}: every slide moves on after ${formatSeconds(seconds, true)}. Click a slide to start; Pause in the Live panel holds it. Save to keep it (ProPresenter 7 reads these timers too).`
    );
  };

  // Redraw the countdown while a timer runs.
  useEffect(() => {
    if (!advanceAt) return;
    const t = setInterval(() => setTick((n) => n + 1), 250);
    return () => clearInterval(t);
  }, [advanceAt]);

  // Edits to the presentation on screen (text, theme) show live straight away.
  useEffect(() => {
    if (!liveSlide || liveRef.current.cleared) return;
    const loaded = decks.find((d) => d.deck.id === liveSlide.deckId);
    const deck = loaded?.deck;
    const slide = deck?.slides[liveSlide.index];
    if (!deck || !slide) return;
    const copyright = copyrightFor(loaded.presentation, liveSlide.index, deck.slides.length);
    const build = liveSlide.build;
    if (slide.text !== liveRef.current.text || copyright !== liveRef.current.copyright || JSON.stringify(slide.layout) !== JSON.stringify(liveRef.current.layout)) {
      pushLive({ text: slide.text, layout: slide.layout, copyright });
      pushStage({ current: stageSlide(slide, deck, build), next: nextForStage(deck, liveSlide.index, liveRow, build) });
    } else if (JSON.stringify(stageSlide(slide, deck, build)) !== JSON.stringify(stageRef.current.current)) {
      // Only the chords or the key changed (transposing), or the notes: the stage follows, the audience is untouched.
      pushStage({ current: stageSlide(slide, deck, build), next: nextForStage(deck, liveSlide.index, liveRow, build) });
    }
  }, [decks, liveSlide, liveRow, pushLive, pushStage, nextForStage, settings]);

  const showBackground = useCallback(
    (bg: Background | null) => {
      clearedMedia.current = bg ? null : rememberCleared(liveRef.current.background, clearedMedia.current);
      pushLive({ background: bg, blackout: false });
    },
    [pushLive]
  );
  const clear = useCallback(() => {
    pushLive({ cleared: true });
    pushStage({ current: null });
  }, [pushLive, pushStage]);
  const clearAll = useCallback(() => {
    // Everything: lyrics, background and audio.
    setAudio(null);
    setLiveSlide(null);
    setLiveRow(null);
    clearedMedia.current = rememberCleared(liveRef.current.background, clearedMedia.current);
    pushLive({ cleared: true, background: null });
    pushStage({ current: null, next: null });
  }, [pushLive, pushStage]);
  const toggleBlackout = useCallback(() => pushLive((prev) => ({ blackout: !prev.blackout })), [pushLive]);
  /** Practice mode: everything works in the preview while the audience screens stay black and silent. Off at every start. */
  const togglePractice = useCallback(() => {
    const on = !liveRef.current.practice;
    pushLive({ practice: on });
    setStatus(on ? 'Practice mode: click away; the audience screens stay black and silent until you turn it off.' : 'Practice mode off: the audience screens show the slides again.');
  }, [pushLive]);

  const logoKey = useRef<() => void>(() => undefined);
  logoKey.current = () => toggleLogo();

  /** The Logo button: the church's logo instead of the slides, until it's pressed again or a slide goes on screen. */
  const toggleLogo = (): void => {
    if (liveRef.current.logo) return pushLive({ logo: null });
    const logo = ccli.current.settings?.logoPath;
    if (!logo) {
      setStatus('Choose your logo first: Preferences ▸ General ▸ Logo.');
      return setShowPrefs(true);
    }
    pushLive({ logo });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      // Find Anything. The menu's Ctrl+K should open it, but it hasn't on some Windows PCs, so the window answers too.
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && (e.code === 'KeyK' || e.key.toLowerCase() === 'k')) {
        e.preventDefault();
        setShowPalette(true);
        return;
      }
      if (e.target instanceof HTMLElement && e.target.closest('input, textarea, select')) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (e.ctrlKey && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void save();
        return;
      }
      if (mode === 'show' && isSelectAll(e)) {
        e.preventDefault();
        showSelectionRef.current.all();
        return;
      }
      if (mode === 'edit' || e.metaKey || e.ctrlKey || e.altKey) return;
      const deck = decksRef.current.find((d) => d.deck.id === selectedId)?.deck;
      const current = deck && liveSlide?.deckId === deck.id ? liveSlide.index : -1;

      // Typing a slide number, then Enter, jumps there; Escape cancels the number first.
      if (/^[0-9]$/.test(e.key)) {
        e.preventDefault();
        setTypedNumber((n) => (n + e.key).slice(-4));
        return;
      }
      if (typedNumber) {
        if (e.key === 'Enter') {
          e.preventDefault();
          const index = deck ? slideForNumber(deck, typedNumber) : null;
          if (deck && index !== null) goLive(deck.id, index);
          setTypedNumber('');
          return;
        }
        if (e.key === 'Backspace') {
          e.preventDefault();
          setTypedNumber((n) => n.slice(0, -1));
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          setTypedNumber('');
          return;
        }
      }

      if (['ArrowRight', 'ArrowDown', 'PageDown', ' '].includes(e.key)) {
        e.preventDefault();
        void step(1);
      } else if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(e.key)) {
        e.preventDefault();
        void step(-1);
      } else if (e.key === 'Escape' && e.shiftKey) {
        clearAll();
      } else if (e.key === 'Escape' || e.key === 'F1') {
        clear();
      } else if (e.key === '.') {
        toggleBlackout();
      } else if (/^[a-z]$/i.test(e.key)) {
        // A group's letter jumps to it (C → Chorus); pressing it again moves to the next one.
        const index = deck ? jumpForKey(deck, e.key, current) : null;
        if (deck && index !== null) {
          e.preventDefault();
          goLive(deck.id, index);
        } else if (e.key.toLowerCase() === 'l') {
          // L shows the logo, unless the song has a group on L.
          e.preventDefault();
          logoKey.current();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [step, clear, clearAll, toggleBlackout, undo, redo, mode, save, selectedId, liveSlide, goLive, typedNumber]);

  // A typed number that's left alone for a while is forgotten.
  useEffect(() => {
    if (!typedNumber) return;
    const t = setTimeout(() => setTypedNumber(''), 4000);
    return () => clearTimeout(t);
  }, [typedNumber]);

  const changeOutput = (value: string): void => {
    const id = value === '' ? null : Number(value);
    setOutputDisplay(id);
    void window.vessel.setOutput(id);
    void window.vessel.updateSettings({ outputDisplayId: id });
  };

  const changeStageOutput = (value: string): void => {
    const id = value === '' ? null : Number(value);
    setStageDisplay(id);
    void window.vessel.setStageOutput(id);
    void window.vessel.updateSettings({ stageDisplayId: id });
  };

  // Restore the last session once settings and displays are known: playlist, fade, screens.
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current || !settings || displays.length === 0) return;
    restored.current = true;
    if (settings.transitionMs !== undefined) pushLive({ transitionMs: settings.transitionMs });
    // The playlist and presentation you had open come back (Preferences ▸ General), and always
    // after Vessel closed unexpectedly. Nothing goes on screen until you choose a slide.
    void window.vessel.lastRunUnclean().then(async (unclean) => {
      const reopen = unclean || settings.reopenLastPlaylist !== false;
      if (reopen && settings.lastPlaylist) await selectPlaylist(settings.lastPlaylist);
      const deck = reopen && settings.lastPresentation ? await openPath(settings.lastPresentation) : null;
      if (unclean)
        setStatus(
          `Vessel closed unexpectedly last time.${settings.lastPlaylist || deck ? ' What you had open is back;' : ''} nothing is on screen until you choose a slide.`
        );
    });
    const ids = new Set(displays.map((d) => d.id));
    // Preferences ▸ Screens can leave the audience screen off until it's chosen.
    if (settings.outputDisplayId != null && ids.has(settings.outputDisplayId) && settings.showOutputAtLaunch !== false) changeOutput(String(settings.outputDisplayId));
    if (settings.stageDisplayId != null && ids.has(settings.stageDisplayId) && settings.stageDisplayId !== settings.outputDisplayId)
      changeStageOutput(String(settings.stageDisplayId));
    // The stream output comes back too, in its window or on its display if that's still there.
    const stream = settings.streamOutput;
    if (settings.showOutputAtLaunch !== false && (stream === 'window' || (typeof stream === 'number' && ids.has(stream)))) void window.vessel.setStreamOutput(stream);
  });

  // Remember the presentation you're on, to reopen it next time (not Bible passages, which have no file).
  const selectedPath = selected?.path;
  useEffect(() => {
    if (!selectedPath || !settings || settings.lastPresentation === selectedPath) return;
    const t = setTimeout(() => void window.vessel.updateSettings({ lastPresentation: selectedPath }).then(setSettings), 800);
    return () => clearTimeout(t);
  }, [selectedPath, settings]);

  // A newer Vessel, found by the background check: a quiet Update button in the toolbar, never a pop-up.
  const [updateVersion, setUpdateVersion] = useState<string | null>(null);
  useEffect(() => {
    void window.vessel.availableUpdate().then(setUpdateVersion);
    return window.vessel.onUpdateAvailable(setUpdateVersion);
  }, []);

  // Notices from the main process (a screen reopened after a crash) and this window's own errors, for the log.
  useEffect(() => {
    const offNotice = window.vessel.onNotice(setStatus);
    // A screen that kept crashing was turned off: show it as off (and remember that).
    const offScreen = window.vessel.onScreenOff((which) => {
      if (which === 'output') {
        setOutputDisplay(null);
        void window.vessel.updateSettings({ outputDisplayId: null });
      } else if (which === 'stage') {
        setStageDisplay(null);
        void window.vessel.updateSettings({ stageDisplayId: null });
      } else void window.vessel.getSettings().then(setSettings);
    });
    const onError = (e: ErrorEvent): void => window.vessel.logError(`${e.message} (${e.filename?.split('/').pop() ?? '?'}:${e.lineno})`);
    const onRejection = (e: PromiseRejectionEvent): void => {
      const r = e.reason as { message?: string; stack?: string } | undefined;
      window.vessel.logError(`Unhandled: ${r?.message ?? String(e.reason)} ${r?.stack?.split('\n')[1]?.trim() ?? ''}`);
    };
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    return () => {
      offNotice();
      offScreen();
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
    };
  }, []);

  // ---- Remote control ----------------------------------------------------

  const [remote, setRemote] = useState<RemoteStatus | null>(null);
  const [showRemote, setShowRemote] = useState(false);
  useEffect(() => {
    void window.vessel.remoteStatus().then(setRemote);
    return window.vessel.onRemoteStatus(setRemote);
  }, []);

  /** What phones show: the presentation you're looking at, the service, what's live and the stage. */
  const openRemote = (): void => setShowRemote(true);

  const remoteState = useMemo<RemoteState>(
    () => ({
      presentation: selected
        ? {
            name: selected.deck.name,
            slides: selected.deck.slides.map((s) => ({ text: s.text, group: s.groupName, color: s.groupColor })),
            liveIndex: liveSlide?.deckId === selected.deck.id ? liveSlide.index : null
          }
        : null,
      service: service
        ? {
            name: service.service.name,
            items: service.service.items.map((it, i) => ({ name: it.name, kind: it.kind, current: i === currentRow, live: i === liveRow }))
          }
        : null,
      live: { text: live.text, cleared: live.cleared, blackout: live.blackout },
      next: stage.next ? { text: stage.next.text, group: stage.next.groupName, color: stage.next.groupColor } : null,
      timer: stage.timer,
      message: stage.message
    }),
    [selected, liveSlide, service, currentRow, liveRow, live, stage]
  );
  const remoteStateRef = useRef(remoteState);
  remoteStateRef.current = remoteState;
  const sentRemote = useRef('');
  useEffect(() => {
    const json = JSON.stringify(remoteState);
    if (json === sentRemote.current) return;
    sentRemote.current = json;
    window.vessel.setRemoteState(remoteState);
  }, [remoteState]);

  // The presenter's items (right-click a service item ▸ For the presenter): with any marked, the
  // presenter remote shows and moves only those. With none, it follows the presentation on screen,
  // or the one the operator has open before it goes live.
  const presenterPaths = useMemo(
    () => (service?.service.items ?? []).flatMap((it) => (it.kind === 'presentation' && it.presenter ? [it.path] : [])),
    [service]
  );
  const presenterPathsKey = presenterPaths.join('\n');
  // Open them quietly, so their slides are ready on the iPad before they go on screen.
  useEffect(() => {
    for (const path of presenterPaths) void openPath(path, { select: false });
  }, [presenterPathsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const [presenterLocked, setPresenterLocked] = useState(false);

  // Fonts the open presentation uses that this computer doesn't have: a notice on it, and
  // the Fonts window, which opens by itself right after an import that needs it.
  const fontsVersion = useFontsVersion();
  const [fontsWindow, setFontsWindow] = useState(false);
  // A font with a stand-in chosen on this computer isn't missing any more (the Fonts window still lists it, to change).
  const missingHere = useMemo(() => (selected ? missingFonts(selected.deck).filter((m) => !m.substitute) : []), [selected, fontsVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!checkFontsAfterImport.current || !selected || !fontsKnown()) return;
    checkFontsAfterImport.current = false;
    if (missingHere.length) setFontsWindow(true);
  }, [selected?.deck.id, fontsVersion, missingHere.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const standInsHere = useMemo(() => (selected ? missingFonts(selected.deck).filter((m) => m.substitute) : []), [selected, fontsVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const fontsNotice =
    missingHere.length === 0 && standInsHere.length > 0 ? (
      <button
        className="fonts-chip quiet"
        onClick={() => setFontsWindow(true)}
        title={`Drawn with stand-ins on this computer: ${standInsHere.map((m) => `${m.font} → ${m.substitute}`).join(', ')}. Click to change.`}
      >
        <FontIcon size={14} /> {standInsHere.length === 1 ? '1 font stand-in' : `${standInsHere.length} font stand-ins`}
      </button>
    ) : missingHere.length > 0 ? (
      <button
        className="fonts-chip"
        onClick={() => setFontsWindow(true)}
        title={`Not on this computer: ${missingHere.map((m) => m.font).join(', ')}. Click to download, add or replace ${missingHere.length === 1 ? 'it' : 'them'}.`}
      >
        <WarningIcon size={14} /> {missingHere.length === 1 ? '1 font missing' : `${missingHere.length} fonts missing`}
      </button>
    ) : null;
  const lastPresenterDeck = useRef<string | null>(null);
  const liveLoaded = decks.find((d) => d.deck.id === liveSlide?.deckId);
  const isTheirs = (d: LoadedDeck | undefined): boolean => !!d?.path && presenterPaths.includes(d.path);
  let presenterDeck: Deck | null;
  if (presenterPaths.length) {
    if (isTheirs(liveLoaded)) lastPresenterDeck.current = liveLoaded!.deck.id;
    const last = decks.find((d) => d.deck.id === lastPresenterDeck.current && isTheirs(d));
    const first = presenterPaths.map((p) => decks.find((d) => d.path === p)).find(Boolean);
    presenterDeck = (last ?? first)?.deck ?? null;
  } else presenterDeck = liveLoaded?.deck ?? selected?.deck ?? null;
  const presenterOnScreen = !!presenterDeck && liveSlide?.deckId === presenterDeck.id;
  /** Why the presenter's Next and Back wait, if they do. */
  const presenterHold: PresenterState['hold'] = presenterLocked
    ? { reason: 'locked', message: 'Your remote is locked by the operator. You can still read your notes.' }
    : presenterPaths.length && !presenterOnScreen
      ? { reason: 'waiting', message: 'Waiting for your slides. The screen is showing something else.' }
      : presenterOnScreen && live.cleared
        ? { reason: 'cleared', message: 'The operator cleared the words. Next works again once your slides are back on screen.' }
        : live.blackout
          ? { reason: 'black', message: 'The screen is black. Press Black to bring it back.' }
          : undefined;
  /** When the presenter's presentation first went on screen, for their "Speaking" time. */
  const speaking = useRef<{ deckId: string; since: number } | null>(null);
  if (liveSlide && speaking.current?.deckId !== liveSlide.deckId) speaking.current = { deckId: liveSlide.deckId, since: Date.now() };
  const presenterState = useMemo<PresenterState>(
    () => ({
      presentation: presenterDeck
        ? {
            id: presenterDeck.id,
            name: presenterDeck.name,
            slides: presenterDeck.slides.map((s) => ({
              text: s.text,
              notes: s.notes ?? '',
              group: s.groupName,
              color: s.groupColor,
              enabled: s.enabled,
              ...(s.chords?.length ? { chordLines: chordSheetLines(s.text, chordsInKey(s.chords, presenterDeck.key)) } : {}),
              ...(stepsOf(s) ? { steps: stepsOf(s) } : {})
            })),
            liveIndex: liveSlide?.deckId === presenterDeck.id ? liveSlide.index : null,
            ...(presenterDeck.slideshow ? { build: liveSlide?.deckId === presenterDeck.id ? liveSlide.build : 0, frames: slideshowFrames(presenterDeck) } : {}),
            speakingSince: speaking.current?.deckId === presenterDeck.id ? speaking.current.since : null,
            ...(playKey(presenterDeck) && presenterDeck.slides.some((s) => s.chords?.length) ? { key: prettyChord(playKey(presenterDeck)!) } : {})
          }
        : null,
      blackout: live.blackout,
      ...(presenterHold ? { hold: presenterHold } : {})
    }),
    [presenterDeck, liveSlide, live.blackout, presenterHold?.reason]
  );
  const presenterStateRef = useRef(presenterState);
  presenterStateRef.current = presenterState;
  const sentPresenter = useRef('');
  useEffect(() => {
    const json = JSON.stringify(presenterState);
    if (json === sentPresenter.current) return;
    sentPresenter.current = json;
    window.vessel.setPresenterState(presenterState);
  }, [presenterState]);
  // Pictures of the presenter's slides, drawn in the background while a presenter is connected.
  const slideSize = settings?.slideSize;
  useEffect(() => {
    if (!remote?.enabled) return;
    window.vessel.setPresenterSlides(presenterDeck ? presenterSlidesJob(presenterDeck, slideSize ?? { width: 1920, height: 1080 }) : null);
  }, [presenterDeck, slideSize, remote?.enabled]);
  useEffect(
    () =>
      window.vessel.onRemoteStateRequest(() => {
        window.vessel.setRemoteState(remoteStateRef.current);
        window.vessel.setPresenterState(presenterStateRef.current);
      }),
    []
  );

  /** Actions from MIDI, a Stream Deck or Companion: the same as the buttons and keys. */
  const runControl = useRef<(a: ControlAction) => void>(() => undefined);
  runControl.current = (a) => {
    const now = Date.now();
    switch (a) {
      case 'next':
        return void step(1);
      case 'prev':
        return void step(-1);
      case 'clear':
        return clear();
      case 'clear-media':
        return showBackground(null);
      case 'clear-all':
        return clearAll();
      case 'black':
        return toggleBlackout();
      case 'logo':
        return toggleLogo();
      case 'video': {
        const c = liveRef.current.videoClock;
        const loop = !!liveRef.current.background?.loop;
        if (c) pushLive({ videoClock: c.playing ? pauseClock(c, now, NaN, loop) : playClock(c, now, NaN, loop) });
        return;
      }
      case 'timer': {
        const t = stageRef.current.timer;
        return pushStage({ timer: isRunning(t) ? pauseTimer(t, now) : startTimer(t, now) });
      }
      case 'timer-reset':
        return pushStage({ timer: resetTimer(stageRef.current.timer) });
      case 'hide-message':
        return pushLive({ message: null });
      case 'hide-lower-third':
        return pushLive({ lowerThird: null });
    }
  };

  // MIDI (Preferences ▸ Control): each note or controller set there runs its action.
  const midi = normalizeMidi(settings?.midi);
  const midiRef = useRef(midi);
  midiRef.current = midi;
  useEffect(() => {
    if (!midi.enabled) return;
    return listenMidi((trigger, input) => {
      const m = midiRef.current;
      if (m.input && m.input !== input) return;
      // Preferences is learning a new trigger: don't run anything meanwhile.
      if (document.querySelector('.midi-learning')) return;
      const action = actionForTrigger(m.bindings, trigger);
      if (action) runControl.current(action);
    });
  }, [midi.enabled]);

  // Phone commands run through the same actions as the keyboard and mouse.
  const remoteCommand = useRef<(c: RemoteCommand, role: RemoteRole) => void>(() => undefined);
  remoteCommand.current = (c, role) => {
    if (role === 'presenter') return presenterCommand(c);
    switch (c.type) {
      case 'next':
        return void step(1);
      case 'prev':
        return void step(-1);
      case 'clear':
        return clear();
      case 'clearAll':
        return clearAll();
      case 'black':
        return toggleBlackout();
      case 'goto':
        if (selected) goLiveChosen(selected.deck.id, c.index);
        return;
      case 'openRow':
        return openRow(c.row);
      case 'timer': {
        const t = stageRef.current.timer;
        const now = Date.now();
        return pushStage({ timer: c.action === 'start' ? startTimer(t, now) : c.action === 'pause' ? pauseTimer(t, now) : resetTimer(t) });
      }
      case 'message':
        return pushStage({ message: c.text });
      case 'action':
        return runControl.current(c.action);
    }
  };
  useEffect(() => window.vessel.onRemoteCommand((c, role) => remoteCommand.current(c, role)), []);

  /**
   * The presenter's buttons act on their own presentation only: Next stops at
   * its last slide rather than moving the service on, and Back at its first.
   */
  const presenterCommand = (c: RemoteCommand): void => {
    const deck = presenterDeck;
    // Locked: nothing at all. Otherwise Black always works (it's the presenter's own way out).
    if (presenterLocked) return;
    if (c.type === 'black') return toggleBlackout();
    // Never put words back after the operator cleared them or blacked out, nor move anything that isn't theirs.
    if (!deck || presenterHold) return;
    const current = liveSlide?.deckId === deck.id ? liveSlide.index : -1;
    if (c.type === 'goto') return deck.slides[c.index] ? goLiveChosen(deck.id, c.index) : undefined;
    if (c.type !== 'next' && c.type !== 'prev') return;
    if (c.type === 'prev' && current < 0) return;
    if (deck.slideshow && current >= 0) {
      const at = { index: current, build: liveSlide!.build };
      const to = c.type === 'next' ? nextClick(deck, at) : previousClick(deck, at);
      if (to) goLiveDeck(deck, to.index, rowOfDeck(deck), to.build);
      return;
    }
    const target = current < 0 ? nextEnabled(deck, -1, 1) : nextEnabled(deck, current, c.type === 'next' ? 1 : -1);
    if (target >= 0) goLiveDeck(deck, target, rowOfDeck(deck));
  };

  // ---- Menu bar ------------------------------------------------------------

  const [showShortcuts, setShowShortcuts] = useState(false);

  // Keep the menu bar's ticks and enabled items in step.
  useEffect(() => {
    window.vessel.setMenuState({ mode, outputId: outputDisplay, stageId: stageDisplay, hasPresentation: !!selected, practice: !!live.practice });
  }, [mode, outputDisplay, stageDisplay, selected, live.practice]);

  /** Undo/Redo from the menu: the text box you're typing in if there is one, else the presentation. */
  const typing = (): boolean => document.activeElement instanceof HTMLElement && !!document.activeElement.closest('input, textarea');

  const appCommand = useRef<(c: AppCommand) => void>(() => undefined);
  appCommand.current = (c) => {
    if (c.startsWith('output:')) return changeOutput(c === 'output:off' ? '' : c.slice(7));
    if (c.startsWith('stage:')) return changeStageOutput(c === 'stage:off' ? '' : c.slice(6));
    switch (c) {
      case 'new-song':
        return setShowNewSong(true);
      case 'open':
        return void openPresentations();
      case 'import-documents':
        return setShowImport(true);
      case 'bible':
        return openBible();
      case 'ccli':
        return setShowCcli(true);
      case 'preferences':
        setPrefsSection(undefined);
        return setShowPrefs(true);
      case 'planning-center':
        return setShowPco(true);
      case 'palette':
        return setShowPalette(true);
      case 'welcome':
        return setShowWelcome(true);
      case 'tour':
        return startTour();
      case 'stream-look':
        setPrefsSection('screens');
        return setShowPrefs(true);
      case 'open-playlist':
        return void openPlaylist();
      case 'import-media':
        return void window.vessel.importMedia().then(setMedia);
      case 'open-vessel':
        return void openVessel();
      case 'export':
        return setExportScope('open');
      case 'export-vessel':
        return setExportVessel(service ? 'service' : selected ? 'presentation' : 'collection');
      case 'save':
        return void save();
      case 'undo':
        return typing() ? void document.execCommand('undo') : undo();
      case 'redo':
        return typing() ? void document.execCommand('redo') : redo();
      case 'mode-show':
        return setMode('show');
      case 'mode-edit':
        return selected ? setMode('edit') : undefined;
      case 'next':
        return void step(1);
      case 'prev':
        return void step(-1);
      case 'clear':
        return clear();
      case 'clear-media':
        return showBackground(null);
      case 'clear-all':
        return clearAll();
      case 'black':
        return toggleBlackout();
      case 'logo':
        return toggleLogo();
      case 'practice':
        return togglePractice();
      case 'samples':
        return void addSamples();
      case 'practice-song':
        return void openPracticeSong().then(() => setMode('show'));
      case 'themes':
        return setShowThemes(true);
      case 'remote':
        return setShowRemote(true);
      case 'shortcuts':
        return setShowShortcuts(true);
    }
  };
  useEffect(() => window.vessel.onAppCommand((c) => appCommand.current(c)), []);

  // ---- Files dragged in from Finder or Explorer ---------------------------

  const [draggingFiles, setDraggingFiles] = useState(false);
  const dropFiles = useRef<(paths: string[], serviceAt?: number) => void>(() => undefined);
  dropFiles.current = (paths, serviceAt) => void addDropped(paths, serviceAt);
  useEffect(() => {
    const hasFiles = (e: DragEvent): boolean => !!e.dataTransfer?.types.includes('Files');
    // dragenter/dragleave fire for every element crossed; count them to know when the drag leaves the window.
    let depth = 0;
    const enter = (e: DragEvent): void => {
      if (!hasFiles(e)) return;
      depth++;
      setDraggingFiles(true);
    };
    const leave = (e: DragEvent): void => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setDraggingFiles(false);
    };
    const over = (e: DragEvent): void => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    // Every drop ends the drag, including one a slide or the media bin handles itself.
    // After the drop has reached its target: hiding the drop spaces any sooner
    // would remove the one being dropped on.
    const ended = (): void => {
      depth = 0;
      setTimeout(() => setDraggingFiles(false), 0);
    };
    const drop = (e: DragEvent): void => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dropFiles.current(window.vessel.pathsOfFiles([...(e.dataTransfer?.files ?? [])]));
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragleave', leave);
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    window.addEventListener('drop', ended, true);
    return () => {
      window.removeEventListener('drop', ended, true);
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, []);

  const liveMenu = async (): Promise<void> => {
    const choice = await window.vessel.showMenu([
      { id: 'clear', label: 'Clear text', accelerator: 'Escape', enabled: !live.cleared },
      { id: 'clear-media', label: 'Clear media', enabled: !!live.background },
      { id: 'clear-all', label: 'Clear all', accelerator: 'Shift+Escape' },
      { id: 'stop-audio', label: 'Stop audio', enabled: !!audio },
      { type: 'separator' },
      { id: 'logo', label: live.logo ? 'Hide the logo' : 'Show the logo', accelerator: 'L' },
      { id: 'black', label: live.blackout ? 'Bring screen back' : 'Black screen', accelerator: '.' }
    ]);
    if (choice === 'stop-audio') setAudio(null);
    else if (choice) appCommand.current(choice as AppCommand);
  };

  const groups = useMemo(() => {
    if (!selected) return [];
    const out: Array<{ groupId: string; name: string; color?: string; hotkey?: string; slides: Array<{ slide: SlideView; index: number }> }> = [];
    const keyOf = new Map(selected.deck.groups.map((g) => [g.id, g.hotkey]));
    // A group starts a new block when it changes, or repeats (Chorus, Chorus) in an arrangement.
    const firstCue = new Map(selected.deck.groups.map((g) => [g.id, g.slides[0]?.cueId]));
    let lastGroupId: string | undefined;
    selected.deck.slides.forEach((slide, index) => {
      const last = out[out.length - 1];
      if (last && slide.groupId === lastGroupId && firstCue.get(slide.groupId) !== slide.cueId) last.slides.push({ slide, index });
      else out.push({ groupId: slide.groupId, name: slide.groupName, color: slide.groupColor, hotkey: keyOf.get(slide.groupId), slides: [{ slide, index }] });
      lastGroupId = slide.groupId;
    });
    return out;
  }, [selected]);

  // ---- The tour ------------------------------------------------------------

  // The steps are made once; what they do goes through refs, so they never re-run on a redraw.
  const tourActions = useRef({ practiceSong: async (): Promise<unknown> => null });
  tourActions.current.practiceSong = async () => {
    setMode('show');
    return openPracticeSong();
  };
  const tourSteps = useMemo<TourStep[]>(() => {
    const k = (key: string): React.JSX.Element => <kbd>{key}</kbd>;
    const mac = navigator.platform.startsWith('Mac');
    return [
      {
        target: '.sidebar',
        title: 'Your songs and this Sunday’s playlist',
        body: (
          <p>
            The library lists your songs; click one to open it. Above it is the service playlist, the running order for the day. Drag songs into it, and add
            headings like “Worship” or “Word”.
          </p>
        )
      },
      {
        target: 'main.slides .group',
        title: 'Click a slide to put it on screen',
        before: () => tourActions.current.practiceSong(),
        body: (
          <>
            <p>This is the practice song, made for trying things.</p>
            <p>
              {k('→')} or {k('Space')} shows the next slide (marked NEXT), {k('Esc')} clears the words and {k('.')} blacks the screen. Groups have letters: {k('C')} jumps to
              the Chorus.
            </p>
          </>
        )
      },
      {
        target: ['.live-controls', '.preview-screen'],
        title: 'What the audience sees',
        body: (
          <p>
            The preview shows exactly what’s on screen, and its badge says whether it’s live. Clear, Black and Logo are here, and <strong>Practice</strong> keeps the
            real screens black while you learn.
          </p>
        )
      },
      {
        target: '.screens-button',
        title: 'Choose your screens',
        body: <p>The projector or TV for the audience, a stage screen for the band, and a stream for your livestream. The dot is green when the audience screen is on.</p>
      },
      {
        target: '.mode-switch',
        title: 'Show and Edit',
        body: <p>Show runs the service. Edit changes a presentation: its words, groups, colours, backgrounds and pictures. Undo works everywhere.</p>
      },
      {
        title: 'Find anything',
        body: (
          <p>
            Press {k(mac ? '⌘K' : 'Ctrl+K')} and type: a song’s name or words, a verse like “John 3:16”, or what you want to do, like “black” or “import”.
          </p>
        )
      },
      {
        target: '.help-button',
        title: 'Come back any time',
        body: <p>This button runs the tour again. The Help menu also has the practice song, and Report a Problem if something goes wrong.</p>
      }
    ];
  }, []);

  const startTour = (): void => {
    setTourOffer(false);
    setShowPalette(false);
    setShowPrefs(false);
    if (showBible) closeBible();
    setMode('show');
    setShowTour(true);
  };
  const endTour = (finished: boolean): void => {
    setShowTour(false);
    if (!settings?.toured) void window.vessel.updateSettings({ toured: true }).then(setSettings);
    if (finished) setStatus('That’s the tour. Run it again any time with the ? button at the top right.');
  };

  /** Everything the ⌘K palette can do, in the order it lists them before anything is typed. */
  const paletteActions: PaletteAction[] = [
    { id: 'new-song', label: 'New song', keys: 'Mod+N', words: 'create lyrics', run: () => setShowNewSong(true) },
    { id: 'black', label: live.blackout ? 'Bring the screen back from black' : 'Black screen', words: 'blackout dark', run: toggleBlackout },
    { id: 'clear', label: 'Clear text', words: 'hide lyrics', run: clear },
    { id: 'clear-all', label: 'Clear all', words: 'reset nothing', run: clearAll },
    { id: 'logo', label: live.logo ? 'Hide the logo' : 'Show the logo', run: toggleLogo },
    { id: 'tour', label: 'Take the tour', words: 'help tutorial learn guide', run: startTour },
    { id: 'samples', label: 'Add the sample songs and media', words: 'demo example service backgrounds', run: () => void addSamples() },
    { id: 'practice-song', label: 'Open the practice song', words: 'sample learn demo try', run: () => void openPracticeSong() },
    { id: 'practice', label: live.practice ? 'Turn practice mode off' : 'Practice mode', words: 'rehearse train learn try safe', run: togglePractice },
    { id: 'screens', label: 'Screens', words: 'output projector display stage stream fade', run: () => setScreensRequest((n) => n + 1) },
    { id: 'open', label: 'Open a presentation', keys: 'Mod+O', words: 'file pro', run: () => void openPresentations() },
    { id: 'import', label: 'Import', keys: 'Mod+I', words: 'powerpoint word text pptx docx txt pro playlist media bible', run: () => setShowImport(true) },
    { id: 'playlist', label: 'Open playlist', words: 'service', run: () => void openPlaylist() },
    { id: 'export', label: 'Export', keys: 'Mod+Shift+E', words: 'pdf print lyrics sheet pictures images png text playlist media', run: () => setExportScope('open') },
    { id: 'open-vessel', label: 'Open a Vessel file', words: 'share import church community themes', run: () => void openVessel() },
    {
      id: 'export-vessel',
      label: 'Share as a Vessel file',
      words: 'export send church community themes service',
      run: () => setExportVessel(service ? 'service' : selected ? 'presentation' : 'collection')
    },
    { id: 'bible', label: 'Bible', keys: 'Mod+B', words: 'scripture verse', run: openBible },
    { id: 'themes', label: 'Themes', words: 'style look font', run: () => setShowThemes(true) },
    {
      id: 'fonts',
      label: 'Fonts for this presentation',
      words: 'font missing install download add typeface replace',
      run: () => (selected ? setFontsWindow(true) : setStatus('Open a presentation first, then choose Fonts for this presentation.'))
    },
    { id: 'clear-media', label: 'Clear media', words: 'background video', run: () => showBackground(null) },
    { id: 'show', label: 'Show mode', keys: 'Mod+1', run: () => setMode('show') },
    { id: 'edit', label: 'Edit mode', keys: 'Mod+2', run: () => selected && setMode('edit') },
    { id: 'save', label: 'Save', keys: 'Mod+S', run: () => void save() },
    { id: 'remote', label: 'Remote control', words: 'phone tablet', run: openRemote },
    { id: 'ccli', label: 'CCLI: copyright and reporting', words: 'licence report', run: () => setShowCcli(true) },
    { id: 'pco', label: 'Planning Center', words: 'plan import service', run: () => setShowPco(true) },
    { id: 'prefs', label: 'Preferences', keys: 'Mod+,', words: 'settings options', run: () => setShowPrefs(true) },
    { id: 'backup', label: 'Back up Vessel', words: 'backup export', run: () => void window.vessel.backUp() },
    { id: 'restore', label: 'Restore from a backup', words: 'import backup', run: () => void window.vessel.restoreBackup() },
    { id: 'updates', label: 'Check for updates', words: 'new version', run: () => void window.vessel.checkForUpdates() },
    { id: 'report', label: 'Report a problem', words: 'bug crash help log support', run: () => void window.vessel.reportProblem() },
    { id: 'shortcuts', label: 'Keyboard shortcuts', keys: 'Mod+/', words: 'keys help', run: () => setShowShortcuts(true) }
  ];

  /** The slide Next will show in the presentation you're looking at (its first, if it isn't on screen). */
  const liveHere = selected && liveSlide?.deckId === selected.deck.id ? liveSlide : null;
  // A slideshow slide with clicks left has no "Next" tile: Next stays on it.
  const upNext = !selected
    ? -1
    : selected.deck.slideshow && liveHere
      ? (nextClick(selected.deck, liveHere)?.index ?? -1) === liveHere.index
        ? -1
        : (nextClick(selected.deck, liveHere)?.index ?? -1)
      : nextEnabled(selected.deck, liveHere ? liveHere.index : -1, 1);

  return (
    <div className={`app ${mediaDrag ? 'resizing' : ''}`} style={{ '--media-height': `${mediaHeight}px` } as React.CSSProperties}>
      <header className="toolbar">
        <div className="toolbar-start">
          <div className="brand">
            <VesselMark size={22} />
            Vessel
          </div>
          <div className="tool-group">
            <ToolButton label="New song" keys="Mod+N" icon={<NewSongIcon size={20} />} onClick={() => setShowNewSong(true)} />
            <ToolButton label="Open a presentation (.pro, or an older .pro5, .pro6, .pro6x)" keys="Mod+O" icon={<OpenIcon size={20} />} onClick={openPresentations} />
            <ToolButton label="Import songs, slides, documents and more" keys="Mod+I" icon={<ImportIcon size={20} />} onClick={() => setShowImport(true)} />
            <ToolButton label="Open playlist" icon={<PlaylistIcon size={20} />} onClick={openPlaylist} />
          </div>
          <div className="tool-group">
            <ToolButton label="Bible" keys="Mod+B" icon={<BibleIcon size={20} />} active={showBible} onClick={() => (showBible ? closeBible() : openBible())} />
            <ToolButton label="Themes" icon={<ThemesIcon size={20} />} onClick={() => setShowThemes(true)} />
            <ToolButton
              label={remote?.enabled ? `Remote control: on${remote.clients ? ` · ${remote.clients} connected` : ''}` : 'Remote control from a phone or tablet'}
              icon={<RemoteIcon size={20} />}
              onClick={openRemote}
              dot={remote?.enabled ? 'on' : undefined}
              badge={remote?.enabled ? remote.clients : undefined}
            />
          </div>
          <div className="tool-group">
            <ToolButton
              label={selected?.dirty ? 'Save (unsaved changes)' : 'Save'}
              keys="Mod+S"
              icon={justSaved ? <CheckIcon size={20} className="icon saved-tick" /> : <SaveIcon size={20} />}
              onClick={() => void save()}
              disabled={!selected}
              dot={selected?.dirty ? 'unsaved' : undefined}
            />
          </div>
        </div>
        <div className="toolbar-center">
          <ModeSwitch mode={mode} canEdit={!!selected} onChange={setMode} />
        </div>
        <div className="toolbar-end">
          {updateVersion && !showingSomething && (
            <button className="update-button" title={`Vessel ${updateVersion} is available. Click to download and install it.`} onClick={() => void window.vessel.installUpdate()}>
              <ImportIcon size={16} />
              Update available
            </button>
          )}
          <div className="tool-group">
            <ScreensButton
              displays={displays}
              outputDisplay={outputDisplay}
              stageDisplay={stageDisplay}
              settings={settings}
              transitionMs={live.transitionMs}
              onOutput={changeOutput}
              onStageOutput={changeStageOutput}
              onStreamOutput={(target) => void window.vessel.setStreamOutput(target).then(setSettings)}
              onTransition={changeTransition}
              onOpenSettings={() => {
                setPrefsSection('screens');
                setShowPrefs(true);
              }}
              openRequest={screensRequest}
            />
            <span className="help-button">
              <ToolButton label="Take the tour" icon={<HelpIcon size={20} />} onClick={startTour} align="end" />
            </span>
            <ToolButton label="Preferences" keys="Mod+," icon={<SettingsIcon size={20} />} onClick={() => setShowPrefs(true)} align="end" />
          </div>
        </div>
      </header>

      <Sidebar
        settings={settings}
        library={library}
        libraryFolders={libraryFolders}
        onLibraryMoved={relocateInLibrary}
        onLibraryChanged={refreshLibrary}
        openDecks={decks.map((d) => ({ path: d.path, name: d.deck.name, dirty: d.dirty, selected: d.deck.id === selectedId }))}
        onOpen={openFromLibrary}
        onSelectOpen={(i) => setSelectedId(decks[i]?.deck.id ?? null)}
        onAddFolder={() => void window.vessel.addLibraryFolder().then((s2) => (setSettings(s2), refreshLibrary()))}
        onRemoveFolder={(f) => void window.vessel.removeLibraryFolder(f).then((s2) => (setSettings(s2), refreshLibrary()))}
        playlists={playlistFiles}
        service={service}
        currentRow={currentRow}
        liveRow={liveRow}
        onSelectPlaylist={(path) => void selectPlaylist(path)}
        onNewPlaylist={newPlaylist}
        onRenameService={(name) => void renameService(name)}
        onDeleteService={() => void deleteService()}
        onDuplicateService={(name) => void duplicateService(name)}
        onShareService={() => setExportVessel('service')}
        onExportService={() => setExportScope('service')}
        onServiceItems={changeServiceItems}
        onOpenRow={openRow}
        onGoLiveRow={(row) => void goLiveRow(row)}
        onGoLivePath={(path) =>
          void openPath(path).then((d) => {
            if (!d) return;
            clearedMedia.current = null;
            goLiveDeck(d.deck, 0, rowForPath(d.path));
          })
        }
        onNewSong={() => setShowNewSong(true)}
        onOpenFiles={() => void openPresentations()}
        onImportDocuments={() => setShowImport(true)}
        onDropFiles={(paths, at) => {
          setDraggingFiles(false);
          dropFiles.current(paths, at);
        }}
        onDuplicateSong={(path) => void duplicateSong(path)}
        onTrashSong={(path) => void trashSong(path)}
        onReveal={(path) => void window.vessel.revealFile(path)}
      />

      <main className="slides">
        {showBible ? (
          <BiblePanel
            themes={themes}
            slideSize={settings?.slideSize}
            refresh={bibleVersion}
            hasService={!!service}
            live={liveSlide && liveSlide.deckId === scriptureDeck.current ? { name: decks.find((d) => d.deck.id === liveSlide.deckId)?.presentation.name ?? '', index: liveSlide.index } : null}
            onShowSlide={showScripture}
            onAddToPresentation={({ presentation, name }) => void addScriptureTo(presentation, name)}
            onAddToService={({ presentation, name }) => void addScriptureToService(presentation, name)}
            onSave={({ presentation, name }) => void keepScripture(presentation, name, false)}
            request={bibleRequest}
            onStatus={setStatus}
            onClose={closeBible}
          />
        ) : null}
        {!showBible && selected && deckMissing.length > 0 && (
          <div className="missing-media" role="status">
            <WarningIcon />
            <span title={deckMissing.join('\n')}>
              {deckMissing.length === 1 ? 'A media file' : `${deckMissing.length} media files`} in this presentation can’t be found:{' '}
              {deckMissing.map(fileName).join(', ')}
            </span>
            <button onClick={() => void findMissing()}>Find…</button>
          </div>
        )}
        {showBible ? null : selected && mode === 'edit' ? (
          <Editor
            key={selected.deck.id}
            deck={selected.deck}
            presentation={selected.presentation}
            apply={apply}
            media={media}
            focusCue={focusCue}
            onFocused={() => setFocusCue(null)}
            history={{ canUndo: selected.past.length > 0, canRedo: selected.future.length > 0, undo, redo }}
            ccliLicence={settings?.ccliLicence ?? ''}
            onMediaLook={(item, look) => void window.vessel.setMediaLook(item.id, look).then(setMedia)}
            fontsNotice={fontsNotice}
          />
        ) : selected ? (
          <>
            <div className="deck-head">
              <h2
                className="deck-title"
                draggable={!!selected.path}
                title={selected.path ? 'Drag into the service to add it' : undefined}
                onDragStart={(e) => {
                  if (!selected.path) return;
                  e.dataTransfer.setData(LIBRARY_MIME, JSON.stringify({ path: selected.path, name: selected.deck.name || fileName(selected.path) }));
                  e.dataTransfer.effectAllowed = 'copy';
                }}
              >
                {selected.deck.name || 'Untitled'}
                {selected.deck.arrangementName && <span className="arrangement"> · {selected.deck.arrangementName}</span>}
              </h2>
              {fontsNotice}
              {selected.deck.slideshow && (
                <span
                  className="slideshow-badge"
                  title={`A slideshow from ${selected.deck.slideshow.source}, shown as it was made: → and Space go click by click. To change the slides, change them in ${selected.deck.slideshow.source} and import it again.${
                    selected.deck.slideshow.stillEffects
                      ? ` ${selected.deck.slideshow.stillEffects === 1 ? 'One effect' : `${selected.deck.slideshow.stillEffects} effects`} (emphasis, motion paths or uncommon ones) ${selected.deck.slideshow.stillEffects === 1 ? 'shows' : 'show'} in place without moving.`
                      : ''
                  }`}
                >
                  Slideshow{selected.deck.slideshow.stillEffects ? ` · ${selected.deck.slideshow.stillEffects} still effect${selected.deck.slideshow.stillEffects === 1 ? '' : 's'}` : ''}
                </span>
              )}
              <button className={deckTimer(selected.deck) ? 'active-toggle' : ''} onClick={() => void timerMenu()} title="Make the slides move on by themselves (an announcement loop)">
                <TimerIcon size={14} /> {deckTimer(selected.deck) ?? 'Timer'}
              </button>
              {(selected.deck.key || selected.deck.slides.some((s) => s.chords?.length)) && (
                <KeyButton
                  songKey={selected.deck.key}
                  guess={guessKey(selected.deck.slides.flatMap((s) => (s.chords ?? []).map((c) => c.chord)))}
                  onChange={(key) => apply((p) => setSongKey(p, key))}
                />
              )}
            </div>
            {groups.map((group, gi) => (
              <div key={gi} className="group">
                {group.name && (
                  <div
                    className="group-label"
                    style={{ borderColor: group.color }}
                    title="Right-click for group options"
                    onContextMenu={(e) => {
                      e.preventDefault();
                      void openGroupMenu(selected.deck, group.groupId, apply);
                    }}
                  >
                    {group.name}
                    {group.hotkey && (
                      <kbd className="hotkey" title={`Press ${group.hotkey} to jump here`}>
                        {group.hotkey}
                      </kbd>
                    )}
                  </div>
                )}
                <div className="slide-grid">
                  {(draggingMedia || draggingFiles) && gi === 0 && group.slides[0] && (
                    <NewMediaSlide first onDropMedia={(drop) => void dropMediaAsSlides(group.groupId, drop, group.slides[0].slide.cueId)} />
                  )}
                  {group.slides.map(({ slide, index }) => (
                    <SlideTile
                      key={slide.id}
                      slide={slide}
                      index={index}
                      live={liveSlide?.deckId === selected.deck.id && liveSlide.index === index}
                      build={liveSlide?.deckId === selected.deck.id && liveSlide.index === index ? liveSlide.build : undefined}
                      next={index === upNext}
                      chosen={showSelection.has(slide.cueId)}
                      onClick={(e) => {
                        if (showSelection.click(slide.cueId, e)) return;
                        showSelection.clear();
                        goLiveChosen(selected.deck.id, index);
                      }}
                      onMenu={() =>
                        void openSlideMenu({
                          deck: selected.deck,
                          slide,
                          targets:
                            showSelection.has(slide.cueId) && showSelection.ids.length > 1
                              ? showSelection.ids.flatMap((id) => selected.deck.slides.find((s) => s.cueId === id) ?? [])
                              : undefined,
                          media,
                          apply,
                          onSelectAll: showSelection.all,
                          onAdjustLook: setLookTarget,
                          onGoLive: () => goLiveChosen(selected.deck.id, index),
                          onCustomTimer: () => setAskTimer({ kind: 'slide', cueId: slide.cueId, seconds: slide.advance?.seconds, to: slide.advance?.to ?? 'next' }),
                          onEditText: () => {
                            setFocusCue(slide.cueId);
                            setMode('edit');
                          }
                        })
                      }
                      onDropSlide={(drag, side) => dropSlideOn(selected.deck, drag, slide, apply, side)}
                      onDropMedia={(drop) => void dropMediaOnSlide(slide, index, drop)}
                    />
                  ))}
                  {(draggingMedia || draggingFiles) && groups.findIndex((g) => g.groupId === group.groupId) === gi && <NewMediaSlide onDropMedia={(drop) => void dropMediaAsSlides(group.groupId, drop)} />}
                </div>
              </div>
            ))}
            {!groups.length && (draggingMedia || draggingFiles) && (
              <div className="slide-grid">
                <NewMediaSlide onDropMedia={(drop) => void dropMediaAsSlides(null, drop)} />
              </div>
            )}
          </>
        ) : (
          <div className="empty-state">
            <h2>{library.length ? 'Pick a song from the library' : 'Let’s get your songs in'}</h2>
            <p className="muted">{library.length ? 'Or start something new:' : 'Start with one of these. You can always add more later.'}</p>
            <div className="empty-actions">
              <button onClick={() => setShowNewSong(true)}>
                <NewSongIcon size={26} />
                <strong>New song</strong>
                <span>Type or paste the words</span>
              </button>
              <button onClick={() => setShowImport(true)}>
                <ImportIcon size={26} />
                <strong>Import</strong>
                <span>Songs, slides, documents and more</span>
              </button>
              <button onClick={() => void openPlaylist()}>
                <PlaylistIcon size={26} />
                <strong>Open a playlist</strong>
                <span>A service you already have</span>
              </button>
              <button onClick={openBible}>
                <BibleIcon size={26} />
                <strong>Bible</strong>
                <span>Show a verse now</span>
              </button>
            </div>
            <p className="muted empty-tip">
              Tip: press <kbd>{navigator.platform.startsWith('Mac') ? '⌘K' : 'Ctrl+K'}</kbd> to find any song, verse or action.
            </p>
          </div>
        )}
      </main>

      <aside className="preview">
        <h3>Live</h3>
        <div className="live-controls">
          <button title="Hide the lyrics (Esc)" onClick={clear}>
            Clear text
          </button>
          <button title="Remove the background" onClick={() => showBackground(null)} disabled={!live.background}>
            Clear media
          </button>
          <button title="Clear text and background (Shift+Esc)" onClick={clearAll}>
            Clear all
          </button>
          <button className={live.logo ? 'active-toggle' : ''} title={settings?.logoPath ? 'Show your logo instead of the slides (L)' : 'Choose your logo in Preferences ▸ General'} onClick={toggleLogo}>
            Logo
          </button>
          <button className={live.blackout ? 'danger active' : ''} title="Black out the screen (.)" onClick={toggleBlackout}>
            Black
          </button>
          <button
            className={`practice-button ${live.practice ? 'on' : ''}`}
            aria-pressed={!!live.practice}
            title="Practice mode: try anything here while the audience screens stay black and silent"
            onClick={togglePractice}
          >
            Practice
          </button>
        </div>
        <div
          className={`preview-screen on-air-${onAir.state}`}
          title="Right-click to clear or black out"
          onContextMenu={(e) => {
            e.preventDefault();
            void liveMenu();
          }}
        >
          {/* With no audience output to play it, the preview plays the video's sound (Preferences ▸ Audio and video). */}
          <AudienceView live={live} muted={!(outputDisplay === null && settings?.previewSound !== false)} />
          <span className={`on-air-badge ${onAir.state}`} aria-live="polite">
            {onAir.label}
          </span>
        </div>
        {liveVideo && live.videoClock?.path === liveVideo.path && <VideoTransport video={liveVideo} clock={live.videoClock} onClock={(videoClock) => pushLive({ videoClock })} />}
        {liveVideo && (
          <div className={`video-sound ${liveVideoItem?.muted ? 'silent' : ''}`}>
            <span className="video-title" title={liveVideo.path}>
              <PlayIcon size={12} /> {mediaName(liveVideo.path)}
            </span>
            {liveVideoItem?.muted ? (
              <>
                <span className="muted">Always muted</span>
                <button onClick={() => void window.vessel.setMediaMuted(liveVideoItem.id, false).then(setMedia)} title="Play this video's sound again">
                  Unmute this video
                </button>
              </>
            ) : (
              <>
                <button
                  className={`sound-icon ${videoSound.muted ? 'active-toggle' : ''}`}
                  onClick={() => setVideoSound((v) => ({ ...v, muted: !v.muted }))}
                  aria-label={videoSound.muted ? 'Unmute video sound' : 'Mute video sound'}
                  title={
                    outputDisplay === null && settings?.previewSound === false
                      ? 'Video sound plays on the audience output (it’s off now)'
                      : videoSound.muted
                        ? 'Muted: click to play the video’s sound'
                        : 'Sound on: click to mute the video'
                  }
                >
                  {videoSound.muted ? <MutedIcon /> : <SoundIcon />}
                </button>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={videoSound.volume}
                  disabled={videoSound.muted}
                  onChange={(e) => setVideoSound((v) => ({ ...v, volume: Number(e.target.value) }))}
                  title={`Video volume on the output: ${Math.round(videoSound.volume * 100)}%`}
                  aria-label="Video volume"
                />
              </>
            )}
          </div>
        )}
        {audio && (
          <AudioPlayer
            track={audio}
            onStop={() => setAudio(null)}
            level={live.practice ? 0 : (settings?.audioLevel ?? 1)}
            routing={{ sinkId: settings?.audioOutputId, delayMs: settings?.audioDelayMs }}
          />
        )}
        {((advanceAt && !live.cleared) || timerPaused) && (
          <div className={`slide-timer ${timerPaused ? 'paused' : ''}`}>
            <span>
              {timerPaused
                ? 'Slide timers paused'
                : `${advanceAt!.to === 'first' ? 'Back to the first slide' : advanceAt!.to === 'random' ? 'Another slide' : 'Next slide'} in ${Math.max(0, Math.ceil((advanceAt!.at - Date.now()) / 1000))}s`}
            </span>
            {!timerPaused && <span className="slide-timer-bar" style={{ width: `${Math.min(100, Math.max(0, 100 - ((advanceAt!.at - Date.now()) / (advanceAt!.seconds * 1000)) * 100))}%` }} />}
            <button onClick={() => setTimerPaused((p) => !p)} title={timerPaused ? 'Let timed slides move on again' : 'Hold this slide; timed slides stop moving on'}>
              {timerPaused ? 'Resume' : 'Pause'}
            </button>
          </div>
        )}
        {typedNumber && (
          <div className="typed-number">
            Go to slide <b>{typedNumber}</b> <kbd>Enter</kbd>
          </div>
        )}
        {outputDisplay === null && (
          <p className="hint output-off-hint">
            The audience can’t see this yet.{' '}
            <button className="link-button" onClick={() => setScreensRequest((n) => n + 1)}>
              Choose a screen…
            </button>
          </p>
        )}
        <MessagePanel
          shown={live.message ?? null}
          saved={normalizeMessages(settings?.messages)}
          timer={stage.timer}
          onShow={(text) => {
            pushLive({ message: { text, timer: stageRef.current.timer } });
            void window.vessel.updateSettings({ messages: rememberMessage(normalizeMessages(settings?.messages), text) }).then(setSettings);
          }}
          onHide={() => pushLive({ message: null })}
          onForget={(id) => void window.vessel.updateSettings({ messages: normalizeMessages(settings?.messages).filter((m) => m.id !== id) }).then(setSettings)}
        />
        <LowerThirdPanel
          shown={live.lowerThird ?? null}
          saved={normalizeLowerThirds(settings?.lowerThirds)}
          onShow={(lowerThird) => {
            pushLive({ lowerThird });
            void window.vessel.updateSettings({ lowerThirds: rememberLowerThird(normalizeLowerThirds(settings?.lowerThirds), lowerThird) }).then(setSettings);
          }}
          onHide={() => pushLive({ lowerThird: null })}
          onForget={(id) => void window.vessel.updateSettings({ lowerThirds: normalizeLowerThirds(settings?.lowerThirds).filter((l) => l.id !== id) }).then(setSettings)}
        />
        {remote?.enabled && (
          <PresenterPanel
            items={(service?.service.items ?? []).flatMap((it) => (it.kind === 'presentation' && it.presenter ? [it.name] : []))}
            presenters={remote.presenters}
            locked={presenterLocked}
            onLock={setPresenterLocked}
          />
        )}
        <StagePanel
          stage={stage}
          onChange={pushStage}
          onLayout={changeStageLayout}
          liveSong={liveDeck && (liveDeck.deck.key || liveDeck.deck.slides.some((s) => s.chords?.length)) ? { key: liveDeck.deck.key, guess: playKey(liveDeck.deck) ?? null } : null}
          onLiveKey={(key) =>
            liveDeck &&
            updateDeck(liveDeck.deck.id, (d) => ({ ...withPresentation(d, setSongKey(d.presentation, key)), past: [...d.past, d.presentation].slice(-HISTORY_LIMIT), future: [] }))
          }
        />
        {stageDisplay === null && <p className="hint">Stage display is off. Choose one with the Screens button, top right.</p>}
      </aside>

      <div
        className={`media-resize ${mediaDrag ? 'dragging' : ''}`}
        role="separator"
        aria-orientation="horizontal"
        aria-label="Media bin height"
        title="Drag to resize the media bin (double-click for the usual size)"
        onPointerDown={startMediaDrag}
        onDoubleClick={() => {
          setMediaHeight(MEDIA_DEFAULT);
          void window.vessel.updateSettings({ mediaBinHeight: MEDIA_DEFAULT }).then(setSettings);
        }}
      />
      <MediaBin
        items={media}
        folders={mediaFolders}
        liveBackground={live.background}
        playingAudio={audio?.path ?? null}
        onTrigger={showBackground}
        onPlayAudio={(item) => setAudio({ path: item.path, name: item.name, key: crypto.randomUUID() })}
        onImport={(folder) => void window.vessel.importMedia(folder).then(setMedia)}
        onRemove={(id) => void window.vessel.removeMedia(id).then(setMedia)}
        onItems={setMedia}
        onFolders={setMediaFolders}
        onMute={(item, muted) => void window.vessel.setMediaMuted(item.id, muted).then(setMedia)}
        onLook={(item, look) => void window.vessel.setMediaLook(item.id, look).then(setMedia)}
        onScale={(item, scale) =>
          void window.vessel.setMediaScale(item.id, scale).then((items) => {
            setMedia(items);
            // On screen now: it changes straight away.
            const now = liveRef.current.background;
            if (now?.path === item.path) pushLive({ background: { ...now, scale: scale ?? backgroundForPath(item.path)?.scale ?? 'fill' } });
          })
        }
        onDropFiles={(paths, folder) => {
          setDraggingFiles(false);
          void addDropped(paths, undefined, folder);
        }}
        songName={selected ? selected.deck.name || 'Untitled' : null}
        onSongBackground={(bg) => apply((p) => p.cues.reduce((q, c) => setSlideBackground(q, uuidOf(c.uuid), bg), p))}
        onSongPicture={(path) => apply((p) => addSlideImage(p, p.cues.map((c) => uuidOf(c.uuid)), path, 'top-right'))}
        onReveal={(path) => void window.vessel.revealFile(path)}
        missing={missing}
        onFindMissing={() => void findMissing(media.filter((m) => missing.includes(m.path)).map((m) => m.path))}
      />

      {draggingFiles && (
        <div className="drop-hint">
          <div>
            <strong>Drop to add</strong>
            <span>Songs, PowerPoint, Word and text files go to the library (drop on the service to add them there too)</span>
            <span>Pictures and videos go to the media bin · Bible files to the Bible · Playlists become service playlists</span>
            <span>Drop a picture or video on a slide to make it the background, or in the dashed space for a new slide</span>
          </div>
        </div>
      )}
      {toast && (
        <div key={toast.key} className={`toast ${toast.tone}`} role="status" aria-live="polite">
          {toast.tone === 'ok' && <CheckIcon size={16} />}
          {toast.text}
        </div>
      )}
      <footer className="statusbar" title={status}>
        {status}
      </footer>
      {showShortcuts && <ShortcutsDialog onClose={() => setShowShortcuts(false)} />}
      {showPrefs && (
        <PreferencesDialog
          settings={settings}
          media={media}
          displays={displays}
          outputDisplay={outputDisplay}
          stageDisplay={stageDisplay}
          onOutput={changeOutput}
          onStageOutput={changeStageOutput}
          onStreamOutput={(target) => void window.vessel.setStreamOutput(target).then(setSettings)}
          initialSection={prefsSection}
          transitionMs={live.transitionMs}
          onTransition={changeTransition}
          onSettings={(patch) => void window.vessel.updateSettings(patch).then(setSettings)}
          onAddFolder={() => void window.vessel.addLibraryFolder().then((s2) => (setSettings(s2), refreshLibrary()))}
          onRemoveFolder={(f) => void window.vessel.removeLibraryFolder(f).then((s2) => (setSettings(s2), refreshLibrary()))}
          videoSound={videoSound}
          onVideoSound={setVideoSound}
          stageLayout={stage.layout ?? normalizeStageLayout(undefined)}
          onStageLayout={changeStageLayout}
          remoteEnabled={!!remote?.enabled}
          remote={remote}
          onOpenRemote={() => {
            setShowPrefs(false);
            void openRemote();
          }}
          onOpenCcli={() => {
            setShowPrefs(false);
            setShowCcli(true);
          }}
          onClose={() => {
            setShowPrefs(false);
            setPrefsSection(undefined);
          }}
        />
      )}
      {fontsWindow && selected && <FontsDialog deck={selected.deck} apply={apply} onClose={() => setFontsWindow(false)} />}
      {lookTarget && (
        <SlideLookDialog
          target={lookTarget}
          media={media}
          apply={apply}
          onMediaLook={(item, look) => void window.vessel.setMediaLook(item.id, look).then(setMedia)}
          onClose={() => setLookTarget(null)}
        />
      )}
      {askTimer && (
        <TimerDialog
          title={askTimer.kind === 'deck' ? 'Timer for every slide' : 'Timer for this slide'}
          seconds={askTimer.seconds}
          loop={askTimer.kind === 'deck' ? askTimer.loop : undefined}
          onCancel={() => setAskTimer(null)}
          onSave={(seconds, loop) => {
            const ask = askTimer;
            setAskTimer(null);
            if (ask.kind === 'deck') {
              apply((p) => setPresentationTimer(p, seconds, loop));
              setStatus(`${loop ? 'Looping' : 'Playing through once'}: every slide moves on after ${formatSeconds(seconds, true)}. Click a slide to start; save to keep it.`);
            } else apply((p) => setSlideAdvance(p, ask.cueId, { seconds, to: ask.to }));
          }}
        />
      )}
      {showCcli && (
        <CcliDialog
          settings={settings}
          onSettings={(patch) => void window.vessel.updateSettings(patch).then(setSettings)}
          onOpenSong={(path) =>
            void openPath(path).then((d) => {
              if (d) setMode('edit');
            })
          }
          onStatus={setStatus}
          onClose={() => setShowCcli(false)}
        />
      )}
      {showWelcome && (
        <WelcomeDialog
          songs={library.filter((l) => !/[\\/]Samples[\\/][^\\/]+$/.test(l.path)).length}
          samples={!!settings?.samplesInstalled}
          displays={displays}
          outputDisplay={outputDisplay}
          onImport={() => setShowImport(true)}
          onNewSong={() => setShowNewSong(true)}
          onAddFolder={() => void window.vessel.addLibraryFolder().then((s2) => (setSettings(s2), refreshLibrary()))}
          onOutput={changeOutput}
          onBible={() => {
            setShowWelcome(false);
            openBible();
          }}
          onClose={() => {
            setShowWelcome(false);
            if (!settings?.toured) setTourOffer(true);
          }}
        />
      )}
      {tourOffer && (
        <div className="modal-backdrop">
          <div className="modal tour-offer" role="dialog" aria-labelledby="tour-offer-title">
            <h2 id="tour-offer-title">Take a one-minute tour?</h2>
            <p className="muted">A quick look at where everything is, using a practice song. You can take it again any time with the ? button.</p>
            <div className="modal-actions">
              <button
                onClick={() => {
                  setTourOffer(false);
                  void window.vessel.updateSettings({ toured: true }).then(setSettings);
                }}
              >
                Not now
              </button>
              <button className="primary" autoFocus onClick={startTour}>
                Take the tour
              </button>
            </div>
          </div>
        </div>
      )}
      {showTour && <Tour steps={tourSteps} onClose={endTour} />}
      {showPalette && (
        <CommandPalette
          actions={paletteActions}
          library={library}
          playlists={playlistFiles}
          onOpenSong={openFromLibrary}
          onOpenPlaylist={(path) => void selectPlaylist(path)}
          onBible={(query) => {
            openBible();
            setBibleRequest({ query, key: Date.now() });
          }}
          onClose={() => setShowPalette(false)}
        />
      )}
      {showPco && <PlanningCenterDialog library={library} onImport={importPlan} onClose={() => setShowPco(false)} />}
      {showImport && (
        <ImportDialog
          folders={mediaFolders}
          onDocuments={(o, kind) => void importDocuments(o, kind)}
          onPresentations={() => {
            setShowImport(false);
            void window.vessel.openFiles('pro').then(addOpened);
          }}
          onPlaylist={() => {
            setShowImport(false);
            void openPlaylist();
          }}
          onVessel={() => {
            setShowImport(false);
            void openVessel();
          }}
          onMedia={(folder) => {
            setShowImport(false);
            void window.vessel.importMedia(folder).then((items) => {
              setMedia(items);
              setStatus('Media added to the media bin.');
            });
          }}
          onBible={() => {
            setShowImport(false);
            void window.vessel.addBibles().then((result) => {
              if (result.added.length) setBibleVersion((v) => v + 1);
              const notes = result.added.map((b) => `Added ${b.name} (${b.abbreviation}): ${b.books} books, ${b.verses.toLocaleString()} verses.`);
              const text = [...notes, ...result.errors.map((e) => `Could not add ${e}`)].join('  ·  ');
              if (text) setStatus(text);
            });
          }}
          onPlanningCenter={() => {
            setShowImport(false);
            setShowPco(true);
          }}
          onCancel={() => setShowImport(false)}
        />
      )}
      {exportScope && (
        <ExportDialog
          presentationName={selected ? selected.deck.name || 'Untitled' : null}
          serviceName={service && service.service.items.length ? service.service.name : null}
          initialScope={exportScope === 'open' ? (service ? 'service' : 'presentation') : exportScope}
          onExport={(kind, scope, options) => void runExport(kind, scope, options)}
          onVessel={() => {
            setExportScope(null);
            setExportVessel(service ? 'service' : selected ? 'presentation' : 'collection');
          }}
          onCancel={() => setExportScope(null)}
        />
      )}
      {exportVessel && (
        <ExportVesselDialog
          presentationName={selected ? selected.deck.name || 'Untitled' : null}
          serviceName={service && service.service.items.length ? service.service.name : null}
          themes={themes.custom}
          library={library}
          playlists={playlistFiles}
          media={media}
          initialKind={exportVessel}
          onExport={(c) => void shareVessel(c)}
          onCancel={() => setExportVessel(null)}
        />
      )}
      {vesselQueue[0] && (
        <VesselPreviewDialog
          key={vesselQueue[0].token}
          preview={vesselQueue[0]}
          onAdd={(choice) => void addFromVessel(choice)}
          onCancel={() => {
            void window.vessel.discardVesselFile(vesselQueue[0].token);
            closeVesselPreview();
          }}
        />
      )}
      {showRemote && <RemoteDialog status={remote} onStatus={setRemote} onClose={() => setShowRemote(false)} />}
      {showNewSong && <NewSongDialog onCreate={(n, l, k) => void createSong(n, l, k)} onCancel={() => setShowNewSong(false)} />}
      {showThemes && (
        <ThemeDialog
          library={themes}
          onLibraryChange={changeThemes}
          presentationName={selected ? selected.deck.name || 'Untitled' : undefined}
          background={live.background}
          onApply={applyThemeToSelected}
          onClose={() => setShowThemes(false)}
        />
      )}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Operator />);
