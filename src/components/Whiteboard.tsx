import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import {
  Stage,
  Layer,
  Line,
  Rect,
  Circle as KonvaCircle,
  Ellipse as KonvaEllipse,
  Arrow as KonvaArrow,
  Transformer,
} from 'react-konva';
import {
  LineData,
  TextData,
  ShapeData,
  MediaData,
  SerializedMediaData,
  RemoteCursorData,
  MemoLineItem,
  MemoShapeItem,
  MemoTextItem,
  MemoMediaItem,
  RemoteCursorsLayer,
  getPolygonPoints,
} from './CanvasItems';
import { v4 as uuidv4 } from 'uuid';
import * as pdfjsLib from 'pdfjs-dist';
// @ts-ignore
import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker;
import {
  doc,
  collection,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
} from 'firebase/firestore';
import { db, OperationType, handleFirestoreError } from '../firebase';
import { TOOLS, ToolType, COLORS } from '../constants';
import {
  Hand,
  Eraser,
  Pen,
  Highlighter,
  Type,
  Trash2,
  Download,
  Circle,
  Minus,
  Image as ImageIcon,
  MousePointer2,
  X,
  Scissors,
  Square,
  Undo,
  Redo,
  Info,
  Lock,
  Unlock,
  ArrowDownToLine,
  ArrowRightToLine,
  Play,
  Pause,
  Volume2,
  VolumeX,
  Layers,
  Users,
  Copy,
  Check,
  UserX,
  LogOut,
  Shield,
  Edit3,
  Eye,
  ArrowUpRight,
} from 'lucide-react';

interface ParticipantInfo {
  userId: string;
  name: string;
  color: string;
  isHost: boolean;
  canWrite: boolean;
  effectiveCanWrite: boolean;
  cursor: { x: number; y: number } | null;
}

interface HistoryState {
  lines: LineData[];
  shapes: ShapeData[];
  texts: TextData[];
  images: MediaData[];
}

const PARTICIPANT_COLORS = [
  '#2563EB',
  '#D97706',
  '#059669',
  '#7C3AED',
  '#DC2626',
  '#0891B2',
  '#4F46E5',
  '#EA580C',
];

function getPersistentUserId(): string {
  try {
    let uid = sessionStorage.getItem('wb_session_user_id');
    if (!uid || !/^[a-zA-Z0-9_-]{1,128}$/.test(uid)) {
      uid = uuidv4();
      sessionStorage.setItem('wb_session_user_id', uid);
    }
    return uid;
  } catch {
    return uuidv4();
  }
}

function getParticipantColor(uid: string): string {
  let hash = 0;
  for (let i = 0; i < uid.length; i++) {
    hash = (hash * 31 + uid.charCodeAt(i)) >>> 0;
  }
  return PARTICIPANT_COLORS[hash % PARTICIPANT_COLORS.length];
}

function generateRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

function imageToDataUrl(img: HTMLImageElement): string {
  try {
    if (img.src.startsWith('data:') && img.src.length < 800000) return img.src;
    const canvas = document.createElement('canvas');
    const maxDim = 1000;
    const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
    canvas.width = Math.max(1, Math.round(img.width * scale));
    canvas.height = Math.max(1, Math.round(img.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.78);
  } catch {
    return '';
  }
}

export default function Whiteboard() {
  const [tool, setTool] = useState<ToolType>(TOOLS.PEN);
  const [color, setColor] = useState<string>(COLORS[0]);
  const [penThickness, setPenThickness] = useState(2);
  const [textFontSize, setTextFontSize] = useState<number>(24);

  const [lines, setLines] = useState<LineData[]>([]);
  const [texts, setTexts] = useState<TextData[]>([]);
  const [shapes, setShapes] = useState<ShapeData[]>([]);
  const [images, setImages] = useState<MediaData[]>([]);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [polygonSides, setPolygonSides] = useState<number>(4);
  const [showInfo, setShowInfo] = useState<boolean>(false);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; id: string } | null>(null);

  // Page lock & static page expansion state
  const [isPageLocked, setIsPageLocked] = useState<boolean>(true);
  const [pageCols, setPageCols] = useState<number>(1);
  const [pageRows, setPageRows] = useState<number>(1);

  // Real-time Collaboration & Permissions state (Firebase Firestore)
  const [userId] = useState<string>(() => getPersistentUserId());
  const [myColor] = useState<string>(() => getParticipantColor(getPersistentUserId()));
  const [displayName, setDisplayName] = useState<string>(() => {
    try {
      return localStorage.getItem('wb_display_name') || '';
    } catch {
      return '';
    }
  });
  const [roomCode, setRoomCode] = useState<string | null>(null);
  const [isConnectingRoom, setIsConnectingRoom] = useState<boolean>(false);
  const [joinCodeInput, setJoinCodeInput] = useState<string>('');
  const [pendingUrlRoom, setPendingUrlRoom] = useState<string | null>(null);
  const [isHost, setIsHost] = useState<boolean>(false);
  const [canWrite, setCanWrite] = useState<boolean>(true);
  const [allGuestsLocked, setAllGuestsLocked] = useState<boolean>(false);
  const [participants, setParticipants] = useState<ParticipantInfo[]>([]);
  const [remoteCursors, setRemoteCursors] = useState<Record<string, RemoteCursorData>>({});
  const [showCollabPanel, setShowCollabPanel] = useState<boolean>(false);
  const [copiedType, setCopiedType] = useState<'link' | 'code' | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [syncStatus, setSyncStatus] = useState<'connected' | 'reconnecting'>('connected');

  const unsubscribesRef = useRef<Array<() => void>>([]);
  const roomCodeRef = useRef<string | null>(null);
  const isHostRef = useRef<boolean>(false);
  const allGuestsLockedRef = useRef<boolean>(false);
  const lastEmitTimeRef = useRef<number>(0);
  const lastCursorEmitRef = useRef<number>(0);
  const lastCursorPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const lastClearedAtRef = useRef<number>(0);
  const prevCanWriteRef = useRef<boolean | null>(null);
  const prevGlobalLockRef = useRef<boolean | null>(null);
  const activeDrawingIdRef = useRef<string | null>(null);
  const activeDrawingRef = useRef<
    | { kind: 'line'; item: LineData }
    | { kind: 'eraser'; item: LineData }
    | { kind: 'shape'; item: ShapeData }
    | { kind: 'lasso'; points: number[] }
    | null
  >(null);
  const toastTimerRef = useRef<any>(null);
  const reconnectTimeoutRef = useRef<any>(null);
  const reconnectAttemptRef = useRef<number>(0);

  useEffect(() => {
    roomCodeRef.current = roomCode;
  }, [roomCode]);

  useEffect(() => {
    isHostRef.current = isHost;
  }, [isHost]);

  useEffect(() => {
    allGuestsLockedRef.current = allGuestsLocked;
  }, [allGuestsLocked]);

  // Effective write permission: true when offline/local, or when Host, or when Guest has canWrite and global guest lock is off
  const effectiveCanWrite = !roomCode || isHost || (canWrite && !allGuestsLocked);

  const isDrawing = useRef(false);
  const eraserDidDragRef = useRef(false);
  const eraserHitQuickArrowIdRef = useRef<string | null>(null);

  const stageRef = useRef<any>(null);
  const mediaLayerRef = useRef<any>(null);
  const layer3Ref = useRef<any>(null);
  const activeDrawLayerRef = useRef<any>(null);
  const activeStrokeNodeRef = useRef<any>(null);
  const activeEraserNodeRef = useRef<any>(null);
  const activeRectNodeRef = useRef<any>(null);
  const activeEllipseNodeRef = useRef<any>(null);
  const activeArrowNodeRef = useRef<any>(null);
  const mediaTransformerRef = useRef<any>(null);
  const annotationTransformerRef = useRef<any>(null);
  const stageTransformRef = useRef<{ x: number; y: number; scale: number }>({ x: 0, y: 0, scale: 1 });

  // History state
  const [history, setHistory] = useState<HistoryState[]>([{ lines: [], shapes: [], texts: [], images: [] }]);
  const [historyStep, setHistoryStep] = useState(0);
  const [shouldSaveHistory, setShouldSaveHistory] = useState(false);

  // Text input state (supports both creating new text and editing existing text by id)
  const [textInput, setTextInput] = useState<{
    id?: string;
    x: number;
    y: number;
    value: string;
    fontSize?: number;
    color?: string;
    fontStyle?: 'normal' | 'bold' | 'italic';
    _createdAt?: number;
  } | null>(null);
  const textInputRef = useRef<HTMLTextAreaElement>(null);

  // Canvas & static page sizing
  const containerRef = useRef<HTMLDivElement>(null);
  const [stageSize, setStageSize] = useState({ width: window.innerWidth, height: window.innerHeight });
  const [baseViewport, setBaseViewport] = useState({ width: window.innerWidth, height: window.innerHeight });
  const [stagePos, setStagePos] = useState({ x: 0, y: 0 });
  const [stageScale, setStageScale] = useState(1);

  const pageWidth = baseViewport.width * pageCols;
  const pageHeight = baseViewport.height * pageRows;

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      setToastMessage(null);
    }, 3500);
  }, []);

  // Clamp stage position so the page is strictly bounded and never infinite
  const clampStagePos = useCallback(
    (
      pos: { x: number; y: number },
      scale = stageScale,
      pWidth = pageWidth,
      pHeight = pageHeight,
      vWidth = stageSize.width,
      vHeight = stageSize.height
    ) => {
      const scaledWidth = pWidth * scale;
      const scaledHeight = pHeight * scale;

      let x = pos.x;
      let y = pos.y;

      if (scaledWidth <= vWidth) {
        x = (vWidth - scaledWidth) / 2;
      } else {
        const minX = vWidth - scaledWidth;
        x = Math.max(minX, Math.min(0, x));
      }

      if (scaledHeight <= vHeight) {
        y = (vHeight - scaledHeight) / 2;
      } else {
        const minY = vHeight - scaledHeight;
        y = Math.max(minY, Math.min(0, y));
      }

      return { x, y };
    },
    [stageScale, pageWidth, pageHeight, stageSize.width, stageSize.height]
  );

  // When effectiveCanWrite becomes false, immediately stop any active drawing and switch to Pan/View mode
  useEffect(() => {
    if (!effectiveCanWrite) {
      isDrawing.current = false;
      activeDrawingIdRef.current = null;
      activeDrawingRef.current = null;
      if (activeStrokeNodeRef.current) activeStrokeNodeRef.current.visible(false);
      if (activeRectNodeRef.current) activeRectNodeRef.current.visible(false);
      if (activeEllipseNodeRef.current) activeEllipseNodeRef.current.visible(false);
      if (activeArrowNodeRef.current) activeArrowNodeRef.current.visible(false);
      if (activeEraserNodeRef.current) activeEraserNodeRef.current.visible(false);
      activeDrawLayerRef.current?.batchDraw();
      layer3Ref.current?.batchDraw();
      setSelectedId(null);
      setTextInput(null);
      setContextMenu(null);
      setTool(TOOLS.PAN);
    } else if (tool === TOOLS.PAN && isPageLocked) {
      setTool(TOOLS.PEN);
    }
  }, [effectiveCanWrite]);

  // Serialize media item for network sync
  const serializeMediaItem = useCallback((m: MediaData): SerializedMediaData | null => {
    if (m.mediaType === 'video') return null; // Videos stay local
    const src = m.src || (m.element instanceof HTMLImageElement ? imageToDataUrl(m.element) : '');
    if (!src || src.length > 850000) return null;
    return {
      id: m.id,
      mediaType: m.mediaType,
      src,
      x: m.x,
      y: m.y,
      width: m.width,
      height: m.height,
      timestamp: m.timestamp,
      isPermanent: m.isPermanent,
      isLocked: m.isLocked,
    };
  }, []);

  // Hydrate incoming serialized media item into HTMLImageElement
  const hydrateMediaItem = useCallback((item: SerializedMediaData) => {
    if (!item || !item.src) return;
    const img = new window.Image();
    img.src = item.src;
    img.onload = () => {
      setImages((prev) => {
        const idx = prev.findIndex((x) => x.id === item.id);
        const mediaObj: MediaData = {
          id: item.id,
          mediaType: item.mediaType || 'image',
          element: img,
          src: item.src,
          x: item.x,
          y: item.y,
          width: item.width,
          height: item.height,
          timestamp: item.timestamp,
          isPermanent: item.isPermanent,
          isLocked: item.isLocked,
        };
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = mediaObj;
          return next;
        }
        return [...prev, mediaObj];
      });
    };
  }, []);

  // Write or delete board operations directly in Firestore
  const writeElementToFirestore = useCallback(
    async (activeRoom: string, kind: 'line' | 'shape' | 'text' | 'media', item: any) => {
      if (!item?.id || !/^[a-zA-Z0-9_-]{1,128}$/.test(item.id)) return;
      const payload = JSON.stringify(item);
      if (payload.length < 2 || payload.length > 900000) return;
      try {
        await setDoc(doc(db, 'rooms', activeRoom, 'elements', item.id), {
          id: item.id,
          kind,
          payload,
          updatedBy: userId,
          updatedAt: Date.now(),
        });
      } catch (err) {
        console.warn(`[Sync] Element write warning for ${item.id}:`, err);
      }
    },
    [userId]
  );

  // Send a board delta operation to Firestore if in a live room and permitted
  const sendBoardOp = useCallback(
    (op: any, throttle = false) => {
      const activeRoom = roomCodeRef.current;
      if (!activeRoom || !effectiveCanWrite || !op) return;
      if (throttle) {
        const now = Date.now();
        // 450ms throttle prevents overwhelming Firestore writes during continuous dragging/drawing
        if (now - lastEmitTimeRef.current < 450) return;
        lastEmitTimeRef.current = now;
      }
      if (op.type === 'upsert-line' && op.item) {
        void writeElementToFirestore(activeRoom, 'line', op.item);
      } else if (op.type === 'upsert-shape' && op.item) {
        void writeElementToFirestore(activeRoom, 'shape', op.item);
      } else if (op.type === 'upsert-text' && op.item) {
        void writeElementToFirestore(activeRoom, 'text', op.item);
      } else if (op.type === 'upsert-media' && op.item) {
        void writeElementToFirestore(activeRoom, 'media', op.item);
      } else if (op.type === 'delete-item' && op.id) {
        deleteDoc(doc(db, 'rooms', activeRoom, 'elements', op.id)).catch((err) =>
          console.warn(`[Sync] Delete element warning for ${op.id}:`, err)
        );
      } else if (op.type === 'clear-board') {
        const clearedTs = Date.now();
        lastClearedAtRef.current = clearedTs;
        updateDoc(doc(db, 'rooms', activeRoom), {
          clearedAt: clearedTs,
          updatedAt: clearedTs,
        }).catch((err) => console.warn('[Sync] Clear board warning:', err));
        getDocs(collection(db, 'rooms', activeRoom, 'elements'))
          .then((snap) => {
            snap.docs.forEach((d) => {
              deleteDoc(d.ref).catch(() => {});
            });
          })
          .catch(() => {});
      } else if (op.type === 'page-resize') {
        const safeCols = Math.min(20, Math.max(1, Number(op.pageCols) || 1));
        const safeRows = Math.min(20, Math.max(1, Number(op.pageRows) || 1));
        updateDoc(doc(db, 'rooms', activeRoom), {
          pageCols: safeCols,
          pageRows: safeRows,
          updatedAt: Date.now(),
        }).catch((err) => console.warn('[Sync] Page resize warning:', err));
      }
    },
    [effectiveCanWrite, writeElementToFirestore]
  );

  const cleanupListeners = useCallback(() => {
    if (reconnectTimeoutRef.current) {
      clearTimeout(reconnectTimeoutRef.current);
      reconnectTimeoutRef.current = null;
    }
    unsubscribesRef.current.forEach((unsub) => {
      try {
        unsub();
      } catch {
        // ignore
      }
    });
    unsubscribesRef.current = [];
  }, []);

  const leaveSession = useCallback(
    (showNotice = true) => {
      const activeRoom = roomCodeRef.current;
      cleanupListeners();

      if (activeRoom) {
        updateDoc(doc(db, 'rooms', activeRoom, 'participants', userId), {
          cursorActive: false,
          lastSeen: Date.now(),
        }).catch(() => {});
      }

      roomCodeRef.current = null;
      setRoomCode(null);
      setIsHost(false);
      setCanWrite(true);
      setAllGuestsLocked(false);
      setParticipants([]);
      setRemoteCursors({});
      setShowCollabPanel(false);
      setSyncStatus('connected');
      reconnectAttemptRef.current = 0;
      prevCanWriteRef.current = null;
      prevGlobalLockRef.current = null;

      const nextUrl = new URL(window.location.href);
      nextUrl.searchParams.delete('room');
      window.history.replaceState({}, '', nextUrl.toString());

      if (showNotice) {
        showToast('Left the live session');
      }
    },
    [cleanupListeners, showToast, userId]
  );

  // Attach Firestore real-time listeners for Room, Participants, and Board Elements with auto-reconnection
  const subscribeToRoom = useCallback(
    (targetCode: string, initialIsHost: boolean) => {
      cleanupListeners();

      const handleSyncIssue = (source: string, err: any) => {
        console.warn(`[Sync] Real-time stream issue on ${source}:`, err);
        // If host kicked the participant or room was deleted, let normal flow handle it
        if (err?.code === 'permission-denied') {
          return;
        }
        setSyncStatus('reconnecting');
        if (!reconnectTimeoutRef.current && roomCodeRef.current === targetCode) {
          const attempt = reconnectAttemptRef.current;
          const backoff = Math.min(2000 * Math.pow(1.5, attempt), 10000);
          reconnectAttemptRef.current = attempt + 1;
          reconnectTimeoutRef.current = setTimeout(() => {
            reconnectTimeoutRef.current = null;
            if (roomCodeRef.current === targetCode) {
              console.log(`[Sync] Re-establishing real-time sync for room ${targetCode}...`);
              subscribeToRoom(targetCode, isHostRef.current);
            }
          }, backoff);
        }
      };

      const markConnected = () => {
        setSyncStatus('connected');
        reconnectAttemptRef.current = 0;
      };

      // 1. Listen to Room document metadata (global guest lock, page size, clear timestamp, pings)
      const roomDocRef = doc(db, 'rooms', targetCode);
      const unsubRoom = onSnapshot(
        roomDocRef,
        (snap) => {
          markConnected();
          if (!snap.exists()) return;
          const data = snap.data();

          const locked = Boolean(data.allGuestsLocked);
          if (
            prevGlobalLockRef.current !== null &&
            prevGlobalLockRef.current !== locked &&
            !initialIsHost
          ) {
            showToast(
              locked
                ? 'Host locked the board for all guests (View-Only)'
                : 'Host unlocked the board for guests'
            );
          }
          prevGlobalLockRef.current = locked;
          allGuestsLockedRef.current = locked;
          setAllGuestsLocked(locked);

          if (typeof data.pageCols === 'number') setPageCols(Math.max(1, data.pageCols));
          if (typeof data.pageRows === 'number') setPageRows(Math.max(1, data.pageRows));

          if (typeof data.clearedAt === 'number' && data.clearedAt > lastClearedAtRef.current) {
            lastClearedAtRef.current = data.clearedAt;
            setLines([]);
            setShapes([]);
            setTexts([]);
            setImages([]);
            setSelectedId(null);
          }
        },
        (err) => handleSyncIssue(`rooms/${targetCode}`, err)
      );

      // 2. Listen to Participants subcollection (permissions, kicks, active user list, live cursors)
      const partsColRef = collection(db, 'rooms', targetCode, 'participants');
      const unsubParts = onSnapshot(
        partsColRef,
        (snap) => {
          markConnected();
          const allDocs = snap.docs.map((d) => d.data());
          const myDoc = allDocs.find((p) => p.userId === userId);
          if (myDoc?.kicked) {
            showToast('You were removed from the session by the host.');
            leaveSession(false);
            return;
          }
          if (myDoc) {
            const myCanWrite = Boolean(myDoc.isHost || myDoc.canWrite);
            if (
              prevCanWriteRef.current !== null &&
              prevCanWriteRef.current !== myCanWrite &&
              !myDoc.isHost
            ) {
              showToast(
                myCanWrite
                  ? 'Host granted you permission to write on the board'
                  : 'Host switched your access to View-Only'
              );
            }
            prevCanWriteRef.current = myCanWrite;
            setCanWrite(myCanWrite);
            setIsHost(Boolean(myDoc.isHost));
          }

          // Filter out kicked participants and compute formatted list cleanly without nested setState
          const now = Date.now();
          const currentGlobalLock = allGuestsLockedRef.current;
          const activeList = allDocs.filter((p) => !p.kicked);
          const formatted: ParticipantInfo[] = activeList
            .map((p) => {
              const lastSeenMs = Number(p.lastSeen) || 0;
              const isFreshCursor = Boolean(p.cursorActive) && (lastSeenMs === 0 || now - lastSeenMs < 25000);
              return {
                userId: p.userId,
                name: p.name || 'Guest',
                color: p.color || '#2563EB',
                isHost: Boolean(p.isHost),
                canWrite: Boolean(p.canWrite),
                effectiveCanWrite: Boolean(p.isHost || (p.canWrite && !currentGlobalLock)),
                cursor: isFreshCursor ? { x: Number(p.cursorX) || 0, y: Number(p.cursorY) || 0 } : null,
              };
            })
            .sort((a, b) => (a.isHost === b.isHost ? a.name.localeCompare(b.name) : a.isHost ? -1 : 1));

          setParticipants(formatted);

          const nextCursors: Record<string, RemoteCursorData> = {};
          for (const p of formatted) {
            if (p.userId !== userId && p.cursor) {
              nextCursors[p.userId] = {
                name: p.name,
                color: p.color,
                x: p.cursor.x,
                y: p.cursor.y,
              };
            }
          }
          setRemoteCursors((prev) => {
            const prevKeys = Object.keys(prev);
            const nextKeys = Object.keys(nextCursors);
            if (
              prevKeys.length === nextKeys.length &&
              nextKeys.every(
                (k) =>
                  prev[k] &&
                  prev[k].x === nextCursors[k].x &&
                  prev[k].y === nextCursors[k].y &&
                  prev[k].name === nextCursors[k].name &&
                  prev[k].color === nextCursors[k].color
              )
            ) {
              return prev;
            }
            return nextCursors;
          });
        },
        (err) => handleSyncIssue(`rooms/${targetCode}/participants`, err)
      );

      // 3. Listen to Board Elements subcollection (batched updates for strokes, shapes, text, media)
      const elementsColRef = collection(db, 'rooms', targetCode, 'elements');
      const unsubElements = onSnapshot(
        elementsColRef,
        (snap) => {
          markConnected();
          const removedIds = new Set<string>();
          const upsertedLines: LineData[] = [];
          const upsertedShapes: ShapeData[] = [];
          const upsertedTexts: TextData[] = [];
          const upsertedMedias: SerializedMediaData[] = [];

          snap.docChanges().forEach((change) => {
            const data = change.doc.data();
            const elId = data.id || change.doc.id;
            if (change.type === 'removed') {
              removedIds.add(elId);
              return;
            }

            // Avoid overwriting the local user's actively drawn stroke mid-drag
            if (isDrawing.current && activeDrawingIdRef.current === elId && data.updatedBy === userId) {
              return;
            }

            let parsed: any;
            try {
              parsed = JSON.parse(data.payload);
            } catch {
              return;
            }
            if (!parsed || !parsed.id) return;

            if (data.kind === 'line') {
              upsertedLines.push(parsed);
            } else if (data.kind === 'shape') {
              upsertedShapes.push(parsed);
            } else if (data.kind === 'text') {
              upsertedTexts.push(parsed);
            } else if (data.kind === 'media') {
              upsertedMedias.push(parsed as SerializedMediaData);
            }
          });

          if (removedIds.size > 0 || upsertedLines.length > 0) {
            setLines((prev) => {
              let next = removedIds.size > 0 ? prev.filter((l) => !removedIds.has(l.id)) : [...prev];
              for (const item of upsertedLines) {
                const idx = next.findIndex((l) => l.id === item.id);
                if (idx >= 0) next[idx] = item;
                else next.push(item);
              }
              return next;
            });
          }

          if (removedIds.size > 0 || upsertedShapes.length > 0) {
            setShapes((prev) => {
              let next = removedIds.size > 0 ? prev.filter((s) => !removedIds.has(s.id)) : [...prev];
              for (const item of upsertedShapes) {
                const idx = next.findIndex((s) => s.id === item.id);
                if (idx >= 0) next[idx] = item;
                else next.push(item);
              }
              return next;
            });
          }

          if (removedIds.size > 0 || upsertedTexts.length > 0) {
            setTexts((prev) => {
              let next = removedIds.size > 0 ? prev.filter((t) => !removedIds.has(t.id)) : [...prev];
              for (const item of upsertedTexts) {
                const idx = next.findIndex((t) => t.id === item.id);
                if (idx >= 0) next[idx] = item;
                else next.push(item);
              }
              return next;
            });
          }

          if (removedIds.size > 0) {
            setImages((prev) => prev.filter((i) => !removedIds.has(i.id)));
            setSelectedId((prev) => (prev && removedIds.has(prev) ? null : prev));
          }

          for (const media of upsertedMedias) {
            hydrateMediaItem(media);
          }
        },
        (err) => handleSyncIssue(`rooms/${targetCode}/elements`, err)
      );

      unsubscribesRef.current = [unsubRoom, unsubParts, unsubElements];
    },
    [cleanupListeners, hydrateMediaItem, leaveSession, showToast, userId]
  );

  // Create or Join a live hosted board session using Firebase Firestore
  const connectToSession = useCallback(
    async (mode: 'create' | 'join', targetRoomCode?: string, customName?: string) => {
      if (isConnectingRoom) return;
      setIsConnectingRoom(true);

      const rawName = (customName ?? displayName).trim() || (mode === 'create' ? 'Host' : 'Guest');
      const safeName = rawName.slice(0, 32);
      try {
        localStorage.setItem('wb_display_name', safeName);
      } catch {
        // ignore
      }
      setDisplayName(safeName);

      try {
        if (mode === 'create') {
          let newCode = generateRoomCode();
          const existingCheck = await getDoc(doc(db, 'rooms', newCode));
          if (existingCheck.exists()) {
            newCode = generateRoomCode();
          }

          const now = Date.now();
          const safeCols = Math.min(20, Math.max(1, pageCols));
          const safeRows = Math.min(20, Math.max(1, pageRows));

          try {
            await setDoc(doc(db, 'rooms', newCode), {
              roomCode: newCode,
              hostId: userId,
              allGuestsLocked: false,
              pageCols: safeCols,
              pageRows: safeRows,
              pingId: '',
              pingX: 0,
              pingY: 0,
              pingColor: '#000000',
              clearedAt: 0,
              updatedAt: now,
            });
          } catch (err) {
            handleFirestoreError(err, OperationType.CREATE, `rooms/${newCode}`);
          }

          try {
            await setDoc(doc(db, 'rooms', newCode, 'participants', userId), {
              userId,
              name: safeName,
              color: myColor,
              isHost: true,
              canWrite: true,
              kicked: false,
              cursorX: 0,
              cursorY: 0,
              cursorActive: false,
              lastSeen: now,
            });
          } catch (err) {
            handleFirestoreError(err, OperationType.CREATE, `rooms/${newCode}/participants/${userId}`);
          }

          // Upload current local board elements into the hosted room
          const uploadPromises: Promise<any>[] = [];
          for (const l of lines) {
            uploadPromises.push(writeElementToFirestore(newCode, 'line', l));
          }
          for (const s of shapes) {
            uploadPromises.push(writeElementToFirestore(newCode, 'shape', s));
          }
          for (const t of texts) {
            uploadPromises.push(writeElementToFirestore(newCode, 'text', t));
          }
          for (const m of images) {
            const serialized = serializeMediaItem(m);
            if (serialized) {
              uploadPromises.push(writeElementToFirestore(newCode, 'media', serialized));
            }
          }
          await Promise.all(uploadPromises);

          roomCodeRef.current = newCode;
          setRoomCode(newCode);
          setIsHost(true);
          setCanWrite(true);
          setAllGuestsLocked(false);
          setPendingUrlRoom(null);

          const nextUrl = new URL(window.location.href);
          nextUrl.searchParams.set('room', newCode);
          window.history.replaceState({}, '', nextUrl.toString());

          subscribeToRoom(newCode, true);
          showToast(`Hosting live room ${newCode}`);
        } else if (mode === 'join' && targetRoomCode) {
          const cleanCode = targetRoomCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
          if (cleanCode.length < 4 || cleanCode.length > 8) {
            showToast('Invalid room code.');
            setIsConnectingRoom(false);
            return;
          }

          let roomSnap;
          try {
            roomSnap = await getDoc(doc(db, 'rooms', cleanCode));
          } catch (err) {
            handleFirestoreError(err, OperationType.GET, `rooms/${cleanCode}`);
          }

          if (!roomSnap || !roomSnap.exists()) {
            showToast(`Room ${cleanCode} not found.`);
            setPendingUrlRoom(null);
            setIsConnectingRoom(false);
            return;
          }

          const roomData = roomSnap.data();
          const amIHost = roomData.hostId === userId;
          const partRef = doc(db, 'rooms', cleanCode, 'participants', userId);
          let partSnap;
          try {
            partSnap = await getDoc(partRef);
          } catch (err) {
            handleFirestoreError(err, OperationType.GET, `rooms/${cleanCode}/participants/${userId}`);
          }

          let initialCanWrite = amIHost;

          if (partSnap && partSnap.exists()) {
            const existingPart = partSnap.data();
            if (existingPart.kicked && !amIHost) {
              showToast('You were removed from this session by the host.');
              setPendingUrlRoom(null);
              setIsConnectingRoom(false);
              return;
            }
            initialCanWrite = Boolean(amIHost || existingPart.canWrite);
            try {
              await updateDoc(partRef, {
                name: safeName,
                color: myColor,
                cursorX: 0,
                cursorY: 0,
                cursorActive: false,
                lastSeen: Date.now(),
              });
            } catch (err) {
              handleFirestoreError(err, OperationType.UPDATE, `rooms/${cleanCode}/participants/${userId}`);
            }
          } else {
            try {
              await setDoc(partRef, {
                userId,
                name: safeName,
                color: myColor,
                isHost: amIHost,
                canWrite: amIHost, // Guests start in View-Only mode by default
                kicked: false,
                cursorX: 0,
                cursorY: 0,
                cursorActive: false,
                lastSeen: Date.now(),
              });
            } catch (err) {
              handleFirestoreError(err, OperationType.CREATE, `rooms/${cleanCode}/participants/${userId}`);
            }
          }

          // Clear local board before loading shared room state
          setLines([]);
          setShapes([]);
          setTexts([]);
          setImages([]);
          setSelectedId(null);

          lastClearedAtRef.current = Number(roomData.clearedAt) || 0;
          prevCanWriteRef.current = initialCanWrite;
          prevGlobalLockRef.current = Boolean(roomData.allGuestsLocked);
          allGuestsLockedRef.current = Boolean(roomData.allGuestsLocked);

          roomCodeRef.current = cleanCode;
          setRoomCode(cleanCode);
          setIsHost(amIHost);
          setCanWrite(initialCanWrite);
          setAllGuestsLocked(Boolean(roomData.allGuestsLocked));
          setPendingUrlRoom(null);

          const nextUrl = new URL(window.location.href);
          nextUrl.searchParams.set('room', cleanCode);
          window.history.replaceState({}, '', nextUrl.toString());

          subscribeToRoom(cleanCode, amIHost);
          showToast(
            amIHost
              ? `Rejoined your hosted room ${cleanCode}`
              : initialCanWrite && !roomData.allGuestsLocked
              ? `Joined room ${cleanCode} (Write enabled)`
              : `Joined room ${cleanCode} (View-Only until host grants access)`
          );
        }
      } finally {
        setIsConnectingRoom(false);
      }
    },
    [
      displayName,
      images,
      isConnectingRoom,
      lines,
      myColor,
      pageCols,
      pageRows,
      serializeMediaItem,
      shapes,
      showToast,
      subscribeToRoom,
      texts,
      userId,
      writeElementToFirestore,
    ]
  );

  // Re-evaluate participant effectiveCanWrite whenever allGuestsLocked changes
  useEffect(() => {
    setParticipants((prev) =>
      prev.map((p) => ({
        ...p,
        effectiveCanWrite: Boolean(p.isHost || (p.canWrite && !allGuestsLocked)),
      }))
    );
  }, [allGuestsLocked]);

  // Host moderation helpers (backed by Firestore)
  const handleToggleUserWrite = async (targetUserId: string, nextCanWrite: boolean) => {
    if (!roomCode || !isHost) return;
    const path = `rooms/${roomCode}/participants/${targetUserId}`;
    try {
      await updateDoc(doc(db, 'rooms', roomCode, 'participants', targetUserId), {
        canWrite: nextCanWrite,
        lastSeen: Date.now(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  };

  const handleToggleGlobalLock = async (nextLocked: boolean) => {
    if (!roomCode || !isHost) return;
    const path = `rooms/${roomCode}`;
    try {
      await updateDoc(doc(db, 'rooms', roomCode), {
        allGuestsLocked: nextLocked,
        updatedAt: Date.now(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  };

  const handleKickParticipant = async (targetUserId: string) => {
    if (!roomCode || !isHost) return;
    const path = `rooms/${roomCode}/participants/${targetUserId}`;
    try {
      await updateDoc(doc(db, 'rooms', roomCode, 'participants', targetUserId), {
        kicked: true,
        canWrite: false,
        lastSeen: Date.now(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  };

  // Check URL for `?room=CODE` on initial load
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const urlRoom = params.get('room')?.trim().toUpperCase();
    if (urlRoom && /^[A-Z0-9]{4,8}$/.test(urlRoom)) {
      setJoinCodeInput(urlRoom);
      setPendingUrlRoom(urlRoom);
    }
  }, []);

  // Ensure listeners are cleaned up when Whiteboard unmounts
  useEffect(() => {
    return () => {
      cleanupListeners();
    };
  }, [cleanupListeners]);

  // Periodic heartbeat (every 15s) to maintain Firestore presence and active session health
  useEffect(() => {
    if (!roomCode) return;
    const interval = setInterval(() => {
      const activeRoom = roomCodeRef.current;
      if (!activeRoom) return;
      updateDoc(doc(db, 'rooms', activeRoom, 'participants', userId), {
        lastSeen: Date.now(),
      }).catch((err) => {
        console.warn('[Sync Heartbeat] Presence touch warning:', err);
      });
    }, 15000);
    return () => clearInterval(interval);
  }, [roomCode, userId]);

  // Reconnect or refresh subscriptions when network recovers or when user returns to active tab
  useEffect(() => {
    const handleOnline = () => {
      const activeRoom = roomCodeRef.current;
      if (activeRoom) {
        console.log('[Sync] Network connection restored; refreshing real-time subscriptions...');
        subscribeToRoom(activeRoom, isHostRef.current);
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        const activeRoom = roomCodeRef.current;
        if (activeRoom) {
          updateDoc(doc(db, 'rooms', activeRoom, 'participants', userId), {
            lastSeen: Date.now(),
          }).catch(() => {});
          if (syncStatus === 'reconnecting' || unsubscribesRef.current.length === 0) {
            console.log('[Sync] Tab visible again; verifying real-time sync active...');
            subscribeToRoom(activeRoom, isHostRef.current);
          }
        }
      }
    };

    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [subscribeToRoom, syncStatus, userId]);

  useEffect(() => {
    const handleResize = () => {
      if (containerRef.current) {
        const newW = containerRef.current.offsetWidth;
        const newH = containerRef.current.offsetHeight;
        setStageSize({ width: newW, height: newH });
        setBaseViewport((prev) => ({
          width: prev.width || newW,
          height: prev.height || newH,
        }));
      }
    };

    window.addEventListener('resize', handleResize);
    handleResize();

    return () => window.removeEventListener('resize', handleResize);
  }, []);

  useEffect(() => {
    setStagePos((prev) => clampStagePos(prev));
  }, [pageWidth, pageHeight, stageScale, stageSize.width, stageSize.height, clampStagePos]);

  useEffect(() => {
    if (tool !== TOOLS.SELECT) {
      setSelectedId(null);
      setContextMenu(null);
    }
  }, [tool]);

  // Keep stageTransformRef updated for zero-re-render dragBoundFunc on media
  useEffect(() => {
    stageTransformRef.current = { x: stagePos.x, y: stagePos.y, scale: stageScale };
  }, [stagePos, stageScale]);

  // Video animation loop — only run while at least one video is actively playing
  useEffect(() => {
    let animId: number;
    const hasPlayingVideos = images.some((m) => m.mediaType === 'video' && m.isPlaying);
    if (hasPlayingVideos) {
      const tick = () => {
        if (mediaLayerRef.current) {
          mediaLayerRef.current.batchDraw();
        }
        animId = requestAnimationFrame(tick);
      };
      animId = requestAnimationFrame(tick);
    }
    return () => {
      if (animId) cancelAnimationFrame(animId);
    };
  }, [images]);

  useEffect(() => {
    if (textInput && textInputRef.current) {
      setTimeout(() => {
        if (textInputRef.current) {
          textInputRef.current.focus();
          const len = textInputRef.current.value.length;
          textInputRef.current.setSelectionRange(len, len);
        }
      }, 30);
    }
  }, [textInput]);

  // Attach Transformer to the correct layer only when in SELECT mode, unlocked, and user has write access
  useEffect(() => {
    if (!mediaTransformerRef.current || !annotationTransformerRef.current || !stageRef.current) return;

    if (!effectiveCanWrite || tool !== TOOLS.SELECT || !selectedId) {
      if (mediaTransformerRef.current.nodes().length > 0) {
        mediaTransformerRef.current.nodes([]);
        mediaTransformerRef.current.getLayer()?.batchDraw();
      }
      if (annotationTransformerRef.current.nodes().length > 0) {
        annotationTransformerRef.current.nodes([]);
        annotationTransformerRef.current.getLayer()?.batchDraw();
      }
      return;
    }

    const selectedMedia = images.find((i) => i.id === selectedId);
    const selectedLine = lines.find((l) => l.id === selectedId);
    const selectedShape = shapes.find((s) => s.id === selectedId);
    const selectedText = texts.find((t) => t.id === selectedId);

    const isLocked =
      selectedMedia?.isLocked ||
      selectedLine?.isLocked ||
      selectedShape?.isLocked ||
      selectedText?.isLocked;

    if (isLocked) {
      if (mediaTransformerRef.current.nodes().length > 0) {
        mediaTransformerRef.current.nodes([]);
        mediaTransformerRef.current.getLayer()?.batchDraw();
      }
      if (annotationTransformerRef.current.nodes().length > 0) {
        annotationTransformerRef.current.nodes([]);
        annotationTransformerRef.current.getLayer()?.batchDraw();
      }
      return;
    }

    const node = stageRef.current.findOne('#' + selectedId);
    if (node) {
      if (selectedMedia) {
        annotationTransformerRef.current.nodes([]);
        mediaTransformerRef.current.nodes([node]);
      } else {
        mediaTransformerRef.current.nodes([]);
        annotationTransformerRef.current.nodes([node]);
      }
    } else {
      mediaTransformerRef.current.nodes([]);
      annotationTransformerRef.current.nodes([]);
    }
    mediaTransformerRef.current.getLayer()?.batchDraw();
    annotationTransformerRef.current.getLayer()?.batchDraw();
  }, [selectedId, tool, texts, shapes, lines, images, effectiveCanWrite]);

  useEffect(() => {
    if (shouldSaveHistory) {
      // Elements are treated immutably in React state, so shallow array copies avoid expensive deep point cloning; cap at 50 entries
      const sliced = history.slice(Math.max(0, historyStep + 1 - 49), historyStep + 1);
      sliced.push({
        lines: [...lines],
        shapes: [...shapes],
        texts: [...texts],
        images: [...images],
      });
      setHistory(sliced);
      setHistoryStep(sliced.length - 1);
      setShouldSaveHistory(false);
    }
  }, [shouldSaveHistory, lines, shapes, texts, images, history, historyStep]);

  const syncFullBoardState = useCallback(
    async (
      nextLines: LineData[],
      nextShapes: ShapeData[],
      nextTexts: TextData[],
      nextImages: MediaData[]
    ) => {
      const activeRoom = roomCodeRef.current;
      if (!activeRoom || !effectiveCanWrite) return;

      const targetIds = new Set<string>([
        ...nextLines.map((l) => l.id),
        ...nextShapes.map((s) => s.id),
        ...nextTexts.map((t) => t.id),
        ...nextImages.map((i) => i.id),
      ]);

      try {
        const existingSnap = await getDocs(collection(db, 'rooms', activeRoom, 'elements'));
        existingSnap.docs.forEach((d) => {
          if (!targetIds.has(d.id)) {
            deleteDoc(d.ref).catch(() => {});
          }
        });
      } catch {
        // ignore
      }

      nextLines.forEach((l) => void writeElementToFirestore(activeRoom, 'line', l));
      nextShapes.forEach((s) => void writeElementToFirestore(activeRoom, 'shape', s));
      nextTexts.forEach((t) => void writeElementToFirestore(activeRoom, 'text', t));
      nextImages.forEach((m) => {
        const serialized = serializeMediaItem(m);
        if (serialized) void writeElementToFirestore(activeRoom, 'media', serialized);
      });
    },
    [effectiveCanWrite, serializeMediaItem, writeElementToFirestore]
  );

  const undo = () => {
    if (!effectiveCanWrite) return;
    if (historyStep > 0) {
      const prevStep = historyStep - 1;
      const state = history[prevStep];
      const nextLines = state.lines.map((l) => ({ ...l, points: [...l.points] }));
      const nextShapes = state.shapes.map((s) => ({ ...s, points: s.points ? [...s.points] : undefined }));
      const nextTexts = state.texts.map((t) => ({ ...t }));
      const nextImages = state.images.map((i) => ({ ...i }));
      setLines(nextLines);
      setShapes(nextShapes);
      setTexts(nextTexts);
      setImages(nextImages);
      setHistoryStep(prevStep);
      setSelectedId(null);
      void syncFullBoardState(nextLines, nextShapes, nextTexts, nextImages);
    }
  };

  const redo = () => {
    if (!effectiveCanWrite) return;
    if (historyStep < history.length - 1) {
      const nextStep = historyStep + 1;
      const state = history[nextStep];
      const nextLines = state.lines.map((l) => ({ ...l, points: [...l.points] }));
      const nextShapes = state.shapes.map((s) => ({ ...s, points: s.points ? [...s.points] : undefined }));
      const nextTexts = state.texts.map((t) => ({ ...t }));
      const nextImages = state.images.map((i) => ({ ...i }));
      setLines(nextLines);
      setShapes(nextShapes);
      setTexts(nextTexts);
      setImages(nextImages);
      setHistoryStep(nextStep);
      setSelectedId(null);
      void syncFullBoardState(nextLines, nextShapes, nextTexts, nextImages);
    }
  };

  const deleteSelected = () => {
    if (!selectedId || !effectiveCanWrite) return;
    const idToDelete = selectedId;
    const media = images.find((i) => i.id === idToDelete);
    if (media && media.mediaType === 'video' && media.element instanceof HTMLVideoElement) {
      media.element.pause();
    }
    setLines((prev) => prev.filter((l) => l.id !== idToDelete));
    setShapes((prev) => prev.filter((s) => s.id !== idToDelete));
    setTexts((prev) => prev.filter((t) => t.id !== idToDelete));
    setImages((prev) => prev.filter((i) => i.id !== idToDelete));
    setSelectedId(null);
    setShouldSaveHistory(true);
    sendBoardOp({ type: 'delete-item', id: idToDelete });
  };

  const toggleLockItem = useCallback(
    (id: string) => {
      if (!effectiveCanWrite) return;
      setLines((prev) =>
        prev.map((l) => {
          if (l.id === id) {
            const updated = { ...l, isLocked: !l.isLocked };
            sendBoardOp({ type: 'upsert-line', item: updated });
            return updated;
          }
          return l;
        })
      );
      setShapes((prev) =>
        prev.map((s) => {
          if (s.id === id) {
            const updated = { ...s, isLocked: !s.isLocked };
            sendBoardOp({ type: 'upsert-shape', item: updated });
            return updated;
          }
          return s;
        })
      );
      setTexts((prev) =>
        prev.map((t) => {
          if (t.id === id) {
            const updated = { ...t, isLocked: !t.isLocked };
            sendBoardOp({ type: 'upsert-text', item: updated });
            return updated;
          }
          return t;
        })
      );
      setImages((prev) =>
        prev.map((i) => {
          if (i.id === id) {
            const updated = { ...i, isLocked: !i.isLocked };
            const serialized = serializeMediaItem(updated);
            if (serialized) sendBoardOp({ type: 'upsert-media', item: serialized });
            return updated;
          }
          return i;
        })
      );
      setShouldSaveHistory(true);
    },
    [effectiveCanWrite, sendBoardOp, serializeMediaItem]
  );

  const startEditingText = useCallback(
    (t: TextData) => {
      if (!effectiveCanWrite || t.isLocked) return;
      setSelectedId(t.id);
      setColor(t.color);
      setTextFontSize(t.fontSize || 24);
      setTextInput({
        id: t.id,
        x: t.x,
        y: t.y,
        value: t.text,
        fontSize: t.fontSize || 24,
        color: t.color,
        fontStyle: t.fontStyle || 'normal',
        _createdAt: Date.now(),
      });
    },
    [effectiveCanWrite]
  );

  const toggleTextBold = useCallback(
    (targetId?: string) => {
      const id = targetId || selectedId;
      if (!effectiveCanWrite || !id) return;
      const targetText = texts.find((t) => t.id === id);
      if (!targetText || targetText.isLocked) return;

      const nextStyle: 'normal' | 'bold' = targetText.fontStyle === 'bold' ? 'normal' : 'bold';
      setTexts((prev) =>
        prev.map((t) => {
          if (t.id === id) {
            const updated: TextData = { ...t, fontStyle: nextStyle };
            sendBoardOp({ type: 'upsert-text', item: updated });
            return updated;
          }
          return t;
        })
      );
      setShouldSaveHistory(true);
    },
    [effectiveCanWrite, selectedId, texts, sendBoardOp]
  );

  const duplicateSelected = useCallback(() => {
    if (!effectiveCanWrite || !selectedId) return;

    const selText = texts.find((t) => t.id === selectedId);
    if (selText) {
      const newText: TextData = {
        ...selText,
        id: uuidv4(),
        x: selText.x + 24,
        y: selText.y + 24,
        timestamp: Date.now(),
        isLocked: false,
      };
      setTexts((prev) => [...prev, newText]);
      sendBoardOp({ type: 'upsert-text', item: newText });
      setSelectedId(newText.id);
      setShouldSaveHistory(true);
      return;
    }

    const selShape = shapes.find((s) => s.id === selectedId);
    if (selShape) {
      const newShape: ShapeData = {
        ...selShape,
        id: uuidv4(),
        x: selShape.x + 24,
        y: selShape.y + 24,
        timestamp: Date.now(),
        isLocked: false,
      };
      setShapes((prev) => [...prev, newShape]);
      sendBoardOp({ type: 'upsert-shape', item: newShape });
      setSelectedId(newShape.id);
      setShouldSaveHistory(true);
      return;
    }

    const selLine = lines.find((l) => l.id === selectedId);
    if (selLine) {
      const newLine: LineData = {
        ...selLine,
        id: uuidv4(),
        x: (selLine.x || 0) + 24,
        y: (selLine.y || 0) + 24,
        timestamp: Date.now(),
        isLocked: false,
      };
      setLines((prev) => [...prev, newLine]);
      sendBoardOp({ type: 'upsert-line', item: newLine });
      setSelectedId(newLine.id);
      setShouldSaveHistory(true);
      return;
    }

    const selMedia = images.find((i) => i.id === selectedId);
    if (selMedia) {
      const newMedia: MediaData = {
        ...selMedia,
        id: uuidv4(),
        x: selMedia.x + 24,
        y: selMedia.y + 24,
        timestamp: Date.now(),
        isLocked: false,
      };
      setImages((prev) => [...prev, newMedia]);
      const serialized = serializeMediaItem(newMedia);
      if (serialized) sendBoardOp({ type: 'upsert-media', item: serialized });
      setSelectedId(newMedia.id);
      setShouldSaveHistory(true);
    }
  }, [effectiveCanWrite, selectedId, texts, shapes, lines, images, sendBoardOp, serializeMediaItem]);

  const toggleVideoPlay = useCallback((id: string) => {
    setImages((prev) =>
      prev.map((item) => {
        if (item.id === id && item.mediaType === 'video' && item.element instanceof HTMLVideoElement) {
          if (item.element.paused) {
            item.element.play();
            return { ...item, isPlaying: true };
          } else {
            item.element.pause();
            return { ...item, isPlaying: false };
          }
        }
        return item;
      })
    );
  }, []);

  const toggleVideoMute = (id: string) => {
    setImages((prev) =>
      prev.map((item) => {
        if (item.id === id && item.mediaType === 'video' && item.element instanceof HTMLVideoElement) {
          item.element.muted = !item.element.muted;
          return { ...item, isMuted: item.element.muted };
        }
        return item;
      })
    );
  };

  const expandVertically = () => {
    if (!effectiveCanWrite) return;
    const nextRows = Math.min(20, pageRows + 1);
    setPageRows(nextRows);
    sendBoardOp({ type: 'page-resize', pageCols, pageRows: nextRows });
    if (!isPageLocked) {
      const nextHeight = baseViewport.height * nextRows;
      setStagePos((prev) =>
        clampStagePos(
          { x: prev.x, y: prev.y - baseViewport.height * 0.5 * stageScale },
          stageScale,
          pageWidth,
          nextHeight
        )
      );
    }
  };

  const expandHorizontally = () => {
    if (!effectiveCanWrite) return;
    const nextCols = Math.min(20, pageCols + 1);
    setPageCols(nextCols);
    sendBoardOp({ type: 'page-resize', pageCols: nextCols, pageRows });
    if (!isPageLocked) {
      const nextWidth = baseViewport.width * nextCols;
      setStagePos((prev) =>
        clampStagePos(
          { x: prev.x - baseViewport.width * 0.5 * stageScale, y: prev.y },
          stageScale,
          nextWidth,
          pageHeight
        )
      );
    }
  };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Ignore keyboard shortcuts if typing in an input or textarea
      const activeTag = document.activeElement?.tagName.toLowerCase();
      if (textInput || activeTag === 'input' || activeTag === 'textarea') return;

      if (!effectiveCanWrite) return;

      if (e.key >= '3' && e.key <= '9') {
        const nextSides = parseInt(e.key);
        setPolygonSides(nextSides);
        if (selectedId) {
          setShapes((prev) =>
            prev.map((s) => {
              if (s.id === selectedId && s.type === 'rectangle' && !s.isLocked) {
                const updated = { ...s, sides: nextSides };
                sendBoardOp({ type: 'upsert-shape', item: updated });
                setShouldSaveHistory(true);
                return updated;
              }
              return s;
            })
          );
        }
      }

      const key = e.key.toLowerCase();
      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        if (key === 'v') setTool(TOOLS.SELECT);
        else if (key === 'p') setTool(TOOLS.PEN);
        else if (key === 'm') setTool(TOOLS.MARKER);
        else if (key === 'e') setTool(TOOLS.ERASER);
        else if (key === 'r') setTool(TOOLS.AREA_ERASER);
        else if (key === 't') setTool(TOOLS.TEXT);
        else if (key === 'l') setTool(TOOLS.LINE);
        else if (key === 'q') setTool(TOOLS.QUICK_ARROW);
        else if (key === 'a') setTool(TOOLS.RECTANGLE);
        else if (key === 'c' || key === 's') setTool(TOOLS.CIRCLE);
      }

      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) {
        deleteSelected();
      }

      // Enter or F2 opens inline edit mode on selected text
      if ((e.key === 'Enter' || e.key === 'F2') && selectedId) {
        const selText = texts.find((t) => t.id === selectedId);
        if (selText && !selText.isLocked) {
          e.preventDefault();
          startEditingText(selText);
          return;
        }
      }

      // Ctrl+D or Cmd+D duplicates selected element
      if ((e.key === 'd' || e.key === 'D') && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        duplicateSelected();
        return;
      }

      // Ctrl+B or Cmd+B toggles bold on selected text
      if ((e.key === 'b' || e.key === 'B') && (e.ctrlKey || e.metaKey) && selectedId) {
        const selText = texts.find((t) => t.id === selectedId);
        if (selText && !selText.isLocked) {
          e.preventDefault();
          toggleTextBold(selText.id);
          return;
        }
      }

      if (e.key === 'z' && (e.ctrlKey || e.metaKey) && !e.shiftKey) {
        undo();
      }

      if (e.key === 'z' && (e.ctrlKey || e.metaKey) && e.shiftKey) {
        redo();
      }
      if (e.key === 'y' && (e.ctrlKey || e.metaKey)) {
        redo();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedId, textInput, history, historyStep, effectiveCanWrite, texts, startEditingText, duplicateSelected, toggleTextBold]);

  const getViewportCenterOnPage = useCallback(
    (itemW: number, itemH: number) => {
      const centerX = (-stagePos.x + stageSize.width / 2) / stageScale - itemW / 2;
      const centerY = (-stagePos.y + stageSize.height / 2) / stageScale - itemH / 2;
      return {
        x: Math.max(20, Math.min(pageWidth - itemW - 20, centerX)),
        y: Math.max(20, Math.min(pageHeight - itemH - 20, centerY)),
      };
    },
    [stagePos, stageSize, stageScale, pageWidth, pageHeight]
  );

  // Paste handler
  useEffect(() => {
    const handlePaste = (e: ClipboardEvent) => {
      if (!effectiveCanWrite) return;
      const items = e.clipboardData?.items;
      if (!items) return;

      for (const item of items) {
        if (item.type.indexOf('image') !== -1) {
          const blob = item.getAsFile();
          if (!blob) continue;

          const img = new window.Image();
          img.src = URL.createObjectURL(blob);
          img.onload = () => {
            const maxSize = 320;
            const scale = Math.min(maxSize / img.width, maxSize / img.height, 1);
            const width = img.width * scale;
            const height = img.height * scale;
            const pos = getViewportCenterOnPage(width, height);
            const id = uuidv4();
            const dataUrl = imageToDataUrl(img);

            const mediaItem: MediaData = {
              id,
              mediaType: 'image',
              element: img,
              src: dataUrl,
              x: pos.x,
              y: pos.y,
              width,
              height,
              timestamp: Date.now(),
              isLocked: false,
            };

            setImages((prev) => [...prev, mediaItem]);
            setTool(TOOLS.SELECT);
            setSelectedId(id);
            setShouldSaveHistory(true);

            const serialized = serializeMediaItem(mediaItem);
            if (serialized) sendBoardOp({ type: 'upsert-media', item: serialized });
          };
        }
      }
    };

    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [getViewportCenterOnPage, effectiveCanWrite, serializeMediaItem, sendBoardOp]);

  const getStagePointerPos = (stage: any) => {
    const ptr = stage.getPointerPosition();
    if (!ptr) return null;
    return {
      x: Math.max(0, Math.min(pageWidth, (ptr.x - stage.x()) / stage.scaleX())),
      y: Math.max(0, Math.min(pageHeight, (ptr.y - stage.y()) / stage.scaleY())),
    };
  };

  const handleContextMenu = (e: any) => {
    e.evt.preventDefault();
    if (!effectiveCanWrite) return;
    const stage = e.target.getStage();
    if (!stage) return;

    const clickedOnEmpty =
      e.target === stage || e.target.name() === 'background' || e.target.name() === 'page-grid';
    if (!clickedOnEmpty) {
      const id = e.target.id();
      if (id) {
        setTool(TOOLS.SELECT);
        setSelectedId(id);
        setContextMenu({ x: e.evt.clientX, y: e.evt.clientY, id });
      }
    } else {
      setContextMenu(null);
    }
  };

  const handleMouseDown = (e: any) => {
    setContextMenu(null);
    if (e.evt.button === 2 || e.evt.button === 3) {
      return;
    }

    const stage = e.target.getStage();
    if (!stage) return;

    if (!effectiveCanWrite) return;

    const clickedOnEmpty =
      e.target === stage || e.target.name() === 'background' || e.target.name() === 'page-grid';
    if (clickedOnEmpty) {
      setSelectedId(null);
    }

    const pos = getStagePointerPos(stage);
    if (!pos) return;

    if (textInput) {
      handleTextSubmit();
      return;
    }

    if (tool === TOOLS.SELECT || tool === TOOLS.PAN) return;

    if (tool === TOOLS.TEXT) {
      // Check if clicking on or near an existing unlocked text element
      const targetId = e.target?.id?.();
      let existingText = targetId ? texts.find((t) => t.id === targetId) : undefined;
      if (!existingText) {
        existingText = texts.find((t) => {
          const w = (t.text.length * (t.fontSize || 20) * 0.6) + 30;
          const h = ((t.fontSize || 20) * 1.5) + 20;
          return pos.x >= t.x - 10 && pos.x <= t.x + w && pos.y >= t.y - 10 && pos.y <= t.y + h;
        });
      }
      if (existingText && !existingText.isLocked) {
        startEditingText(existingText);
        return;
      }
      setTextInput({
        x: pos.x,
        y: pos.y,
        value: '',
        fontSize: textFontSize,
        color,
        fontStyle: 'normal',
        _createdAt: Date.now(),
      });
      return;
    }

    isDrawing.current = true;

    if (tool === TOOLS.ERASER && e.evt.shiftKey) {
      const ptr = stage.getPointerPosition();
      if (ptr) {
        const shape = stage.getIntersection(ptr);
        if (shape && shape.name() !== 'background' && shape.name() !== 'page-grid') {
          const id = shape.id();
          if (id) {
            setLines((prev) => prev.filter((l) => l.id !== id));
            setShapes((prev) => prev.filter((s) => s.id !== id));
            setTexts((prev) => prev.filter((t) => t.id !== id));
            setImages((prev) => prev.filter((i) => i.id !== id || i.isLocked));
            setShouldSaveHistory(true);
            sendBoardOp({ type: 'delete-item', id });
          }
        }
      }
      return;
    }

    if (tool === TOOLS.AREA_ERASER) {
      const pts = [pos.x, pos.y];
      activeDrawingRef.current = { kind: 'lasso', points: pts };
      const strokeNode = activeStrokeNodeRef.current;
      if (strokeNode) {
        strokeNode.x(0);
        strokeNode.y(0);
        strokeNode.points(pts);
        strokeNode.stroke('#ef4444');
        strokeNode.fill('rgba(239, 68, 68, 0.2)');
        strokeNode.strokeWidth(2);
        strokeNode.dash([5, 5]);
        strokeNode.opacity(1);
        strokeNode.tension(0);
        strokeNode.closed(true);
        strokeNode.visible(true);
        activeDrawLayerRef.current?.batchDraw();
      }
      return;
    }

    const id = uuidv4();
    activeDrawingIdRef.current = id;
    let strokeWidth = tool === TOOLS.PEN || tool === TOOLS.QUICK_ARROW ? penThickness : 2;
    if (tool === TOOLS.MARKER) strokeWidth = 12;
    if (tool === TOOLS.ERASER) strokeWidth = 24;

    if (tool === TOOLS.LINE) {
      const newShape: ShapeData = {
        id,
        type: 'line',
        x: 0,
        y: 0,
        points: [pos.x, pos.y, pos.x, pos.y],
        color,
        strokeWidth,
        timestamp: Date.now(),
      };
      activeDrawingRef.current = { kind: 'shape', item: newShape };
      const strokeNode = activeStrokeNodeRef.current;
      if (strokeNode) {
        strokeNode.x(0);
        strokeNode.y(0);
        strokeNode.points(newShape.points);
        strokeNode.stroke(color);
        strokeNode.fill(undefined);
        strokeNode.strokeWidth(strokeWidth);
        strokeNode.dash([]);
        strokeNode.opacity(1);
        strokeNode.tension(0);
        strokeNode.closed(false);
        strokeNode.visible(true);
        activeDrawLayerRef.current?.batchDraw();
      }
    } else if (tool === TOOLS.QUICK_ARROW) {
      // Remove any existing quick arrow created by this user as soon as a new one begins
      const previousQuickArrowIds = shapes
        .filter((s) => s.type === 'quick_arrow' && (!s.ownerId || s.ownerId === userId))
        .map((s) => s.id);
      if (previousQuickArrowIds.length > 0) {
        const removeSet = new Set(previousQuickArrowIds);
        setShapes((prev) => prev.filter((s) => !removeSet.has(s.id)));
        previousQuickArrowIds.forEach((oldId) => sendBoardOp({ type: 'delete-item', id: oldId }));
      }

      const arrowStrokeWidth = Math.max(2, strokeWidth);
      const pointerSize = Math.max(10, arrowStrokeWidth * 3.5);
      const newShape: ShapeData = {
        id,
        type: 'quick_arrow',
        x: 0,
        y: 0,
        points: [pos.x, pos.y, pos.x, pos.y],
        color,
        strokeWidth: arrowStrokeWidth,
        timestamp: Date.now(),
        ownerId: userId,
      };
      activeDrawingRef.current = { kind: 'shape', item: newShape };
      const arrowNode = activeArrowNodeRef.current;
      if (arrowNode) {
        arrowNode.x(0);
        arrowNode.y(0);
        arrowNode.points(newShape.points);
        arrowNode.stroke(color);
        arrowNode.fill(color);
        arrowNode.strokeWidth(arrowStrokeWidth);
        arrowNode.pointerLength(pointerSize);
        arrowNode.pointerWidth(pointerSize);
        arrowNode.visible(true);
        activeDrawLayerRef.current?.batchDraw();
      }
    } else if (tool === TOOLS.RECTANGLE) {
      const newShape: ShapeData = {
        id,
        type: 'rectangle',
        x: pos.x,
        y: pos.y,
        width: 0,
        height: 0,
        color,
        strokeWidth,
        timestamp: Date.now(),
        sides: polygonSides,
        isRegular: e.evt.ctrlKey || e.evt.metaKey,
      };
      activeDrawingRef.current = { kind: 'shape', item: newShape };
      if (polygonSides !== 4) {
        const strokeNode = activeStrokeNodeRef.current;
        if (strokeNode) {
          strokeNode.x(pos.x);
          strokeNode.y(pos.y);
          strokeNode.points([]);
          strokeNode.stroke(color);
          strokeNode.fill(undefined);
          strokeNode.strokeWidth(strokeWidth);
          strokeNode.dash([]);
          strokeNode.opacity(1);
          strokeNode.tension(0);
          strokeNode.closed(true);
          strokeNode.visible(true);
          activeDrawLayerRef.current?.batchDraw();
        }
      } else {
        const rectNode = activeRectNodeRef.current;
        if (rectNode) {
          rectNode.x(pos.x);
          rectNode.y(pos.y);
          rectNode.width(0);
          rectNode.height(0);
          rectNode.stroke(color);
          rectNode.strokeWidth(strokeWidth);
          rectNode.visible(true);
          activeDrawLayerRef.current?.batchDraw();
        }
      }
    } else if (tool === TOOLS.CIRCLE) {
      const newShape: ShapeData = {
        id,
        type: 'ellipse',
        x: pos.x,
        y: pos.y,
        width: 0,
        height: 0,
        color,
        strokeWidth,
        timestamp: Date.now(),
        isRegular: e.evt.ctrlKey || e.evt.metaKey,
      };
      activeDrawingRef.current = { kind: 'shape', item: newShape };
      const ellipseNode = activeEllipseNodeRef.current;
      if (ellipseNode) {
        ellipseNode.x(pos.x);
        ellipseNode.y(pos.y);
        ellipseNode.radiusX(0);
        ellipseNode.radiusY(0);
        ellipseNode.stroke(color);
        ellipseNode.strokeWidth(strokeWidth);
        ellipseNode.visible(true);
        activeDrawLayerRef.current?.batchDraw();
      }
    } else if (tool === TOOLS.ERASER) {
      eraserDidDragRef.current = false;
      eraserHitQuickArrowIdRef.current = null;
      const ptr = stage.getPointerPosition();
      if (ptr) {
        const hitShape = stage.getIntersection(ptr);
        const hitId = hitShape?.id?.();
        if (hitId) {
          const hitQuickArrow = shapes.find(
            (s) => s.id === hitId && s.type === 'quick_arrow' && !s.isLocked
          );
          if (hitQuickArrow) {
            eraserHitQuickArrowIdRef.current = hitQuickArrow.id;
          }
        }
      }

      const newLine: LineData = {
        id,
        tool,
        x: 0,
        y: 0,
        points: [pos.x, pos.y],
        color: '#ffffff',
        strokeWidth,
        timestamp: Date.now(),
      };
      activeDrawingRef.current = { kind: 'eraser', item: newLine };
      const eraserNode = activeEraserNodeRef.current;
      if (eraserNode) {
        eraserNode.points(newLine.points);
        eraserNode.strokeWidth(strokeWidth);
        eraserNode.visible(!eraserHitQuickArrowIdRef.current);
        layer3Ref.current?.batchDraw();
      }
    } else {
      const newLine: LineData = {
        id,
        tool,
        x: 0,
        y: 0,
        points: [pos.x, pos.y],
        color,
        strokeWidth,
        timestamp: Date.now(),
      };
      activeDrawingRef.current = { kind: 'line', item: newLine };
      const strokeNode = activeStrokeNodeRef.current;
      if (strokeNode) {
        strokeNode.x(0);
        strokeNode.y(0);
        strokeNode.points(newLine.points);
        strokeNode.stroke(color);
        strokeNode.fill(undefined);
        strokeNode.strokeWidth(strokeWidth);
        strokeNode.dash([]);
        strokeNode.opacity(tool === TOOLS.MARKER ? 0.5 : 1);
        strokeNode.tension(0.5);
        strokeNode.closed(false);
        strokeNode.visible(true);
        activeDrawLayerRef.current?.batchDraw();
      }
    }
  };

  const handleMouseLeave = () => {
    const activeRoom = roomCodeRef.current;
    if (activeRoom) {
      updateDoc(doc(db, 'rooms', activeRoom, 'participants', userId), {
        cursorActive: false,
      }).catch(() => {});
    }
  };

  const handleMouseMove = (e: any) => {
    const stage = e.target.getStage();
    if (!stage) return;

    const pos = getStagePointerPos(stage);
    if (!pos) return;

    // Broadcast live cursor position to room participants via Firestore
    // Throttled to at least 1000ms with >= 15px movement or 3000ms heartbeat to strictly respect Firestore limits
    const activeRoom = roomCodeRef.current;
    if (activeRoom) {
      const now = Date.now();
      const dx = pos.x - lastCursorPosRef.current.x;
      const dy = pos.y - lastCursorPosRef.current.y;
      const dist = Math.hypot(dx, dy);
      if ((now - lastCursorEmitRef.current >= 1000 && dist >= 15) || now - lastCursorEmitRef.current >= 3000) {
        lastCursorEmitRef.current = now;
        lastCursorPosRef.current = { x: pos.x, y: pos.y };
        updateDoc(doc(db, 'rooms', activeRoom, 'participants', userId), {
          cursorX: Math.round(pos.x),
          cursorY: Math.round(pos.y),
          cursorActive: true,
          lastSeen: now,
        }).catch(() => {});
      }
    }

    if (!isDrawing.current || !effectiveCanWrite) return;

    if (tool === TOOLS.ERASER && e.evt.shiftKey) {
      const ptr = stage.getPointerPosition();
      if (ptr) {
        const shape = stage.getIntersection(ptr);
        if (shape && shape.name() !== 'background' && shape.name() !== 'page-grid') {
          const id = shape.id();
          if (id) {
            setLines((prev) => prev.filter((l) => l.id !== id));
            setShapes((prev) => prev.filter((s) => s.id !== id));
            setTexts((prev) => prev.filter((t) => t.id !== id));
            setImages((prev) => prev.filter((i) => i.id !== id || i.isLocked));
            setShouldSaveHistory(true);
            sendBoardOp({ type: 'delete-item', id });
          }
        }
      }
      return;
    }

    const active = activeDrawingRef.current;
    if (!active) return;

    if (active.kind === 'lasso') {
      const pts = active.points;
      const lx = pts[pts.length - 2];
      const ly = pts[pts.length - 1];
      if ((pos.x - lx) * (pos.x - lx) + (pos.y - ly) * (pos.y - ly) < 9) return;
      pts.push(pos.x, pos.y);
      if (activeStrokeNodeRef.current) {
        activeStrokeNodeRef.current.points(pts);
        activeDrawLayerRef.current?.batchDraw();
      }
      return;
    }

    if (active.kind === 'shape') {
      const shape = active.item;
      if (shape.type === 'line' && shape.points) {
        shape.points = [shape.points[0], shape.points[1], pos.x, pos.y];
        if (activeStrokeNodeRef.current) {
          activeStrokeNodeRef.current.points(shape.points);
          activeDrawLayerRef.current?.batchDraw();
        }
        sendBoardOp({ type: 'upsert-shape', item: shape }, true);
      } else if (shape.type === 'quick_arrow' && shape.points) {
        shape.points = [shape.points[0], shape.points[1], pos.x, pos.y];
        if (activeArrowNodeRef.current) {
          activeArrowNodeRef.current.points(shape.points);
          activeDrawLayerRef.current?.batchDraw();
        }
      } else if (shape.type === 'ellipse') {
        let width = Math.abs(pos.x - shape.x) * 2;
        let height = Math.abs(pos.y - shape.y) * 2;
        if (e.evt.ctrlKey || e.evt.metaKey) {
          const dx = pos.x - shape.x;
          const dy = pos.y - shape.y;
          const radius = Math.sqrt(dx * dx + dy * dy);
          width = radius * 2;
          height = radius * 2;
        }
        shape.width = width;
        shape.height = height;
        if (activeEllipseNodeRef.current) {
          activeEllipseNodeRef.current.radiusX(width / 2);
          activeEllipseNodeRef.current.radiusY(height / 2);
          activeDrawLayerRef.current?.batchDraw();
        }
        sendBoardOp({ type: 'upsert-shape', item: shape }, true);
      } else if (shape.type === 'rectangle') {
        let width = pos.x - shape.x;
        let height = pos.y - shape.y;
        if (e.evt.ctrlKey || e.evt.metaKey) {
          const size = Math.max(Math.abs(width), Math.abs(height));
          width = width < 0 ? -size : size;
          height = height < 0 ? -size : size;
        }
        shape.width = width;
        shape.height = height;
        const sides = shape.sides || 4;
        if (sides !== 4 && activeStrokeNodeRef.current) {
          activeStrokeNodeRef.current.points(getPolygonPoints(sides, width, height));
          activeDrawLayerRef.current?.batchDraw();
        } else if (activeRectNodeRef.current) {
          activeRectNodeRef.current.width(width);
          activeRectNodeRef.current.height(height);
          activeDrawLayerRef.current?.batchDraw();
        }
        sendBoardOp({ type: 'upsert-shape', item: shape }, true);
      }
      return;
    }

    // Freehand pen / marker / eraser — decimate points < 2.5px apart for smooth & fast splines
    const lineItem = active.item;
    const pts = lineItem.points;
    const lastX = pts[pts.length - 2];
    const lastY = pts[pts.length - 1];
    const dx = pos.x - lastX;
    const dy = pos.y - lastY;
    if (dx * dx + dy * dy < 6.25) return;

    pts.push(pos.x, pos.y);
    if (active.kind === 'eraser') {
      eraserDidDragRef.current = true;
      if (eraserHitQuickArrowIdRef.current) {
        const hitArrowId = eraserHitQuickArrowIdRef.current;
        eraserHitQuickArrowIdRef.current = null;
        setShapes((prev) => prev.filter((s) => s.id !== hitArrowId));
        sendBoardOp({ type: 'delete-item', id: hitArrowId });
        setShouldSaveHistory(true);
      }
      const ptr = stage.getPointerPosition();
      if (ptr) {
        const hitShape = stage.getIntersection(ptr);
        const hitId = hitShape?.id?.();
        if (hitId) {
          const hitQuickArrow = shapes.find(
            (s) => s.id === hitId && s.type === 'quick_arrow' && !s.isLocked
          );
          if (hitQuickArrow) {
            setShapes((prev) => prev.filter((s) => s.id !== hitQuickArrow.id));
            sendBoardOp({ type: 'delete-item', id: hitQuickArrow.id });
            setShouldSaveHistory(true);
          }
        }
      }
      if (activeEraserNodeRef.current) {
        activeEraserNodeRef.current.visible(true);
        activeEraserNodeRef.current.points(pts);
        layer3Ref.current?.batchDraw();
      }
    } else {
      if (activeStrokeNodeRef.current) {
        activeStrokeNodeRef.current.points(pts);
        activeDrawLayerRef.current?.batchDraw();
      }
    }
    sendBoardOp({ type: 'upsert-line', item: lineItem }, true);
  };

  const handleMouseUp = () => {
    if (!isDrawing.current) return;
    isDrawing.current = false;
    activeDrawingIdRef.current = null;

    // Hide all imperative preview nodes
    if (activeStrokeNodeRef.current) activeStrokeNodeRef.current.visible(false);
    if (activeRectNodeRef.current) activeRectNodeRef.current.visible(false);
    if (activeEllipseNodeRef.current) activeEllipseNodeRef.current.visible(false);
    if (activeArrowNodeRef.current) activeArrowNodeRef.current.visible(false);
    activeDrawLayerRef.current?.batchDraw();

    if (activeEraserNodeRef.current) {
      activeEraserNodeRef.current.visible(false);
      layer3Ref.current?.batchDraw();
    }

    const active = activeDrawingRef.current;
    activeDrawingRef.current = null;
    if (!active) return;

    if (active.kind === 'lasso') {
      if (active.points.length > 4) {
        const lassoShape: ShapeData = {
          id: uuidv4(),
          type: 'area_eraser',
          x: 0,
          y: 0,
          points: [...active.points],
          color: '#ffffff',
          strokeWidth: 0,
          timestamp: Date.now(),
        };
        setShapes((prev) => [...prev, lassoShape]);
        sendBoardOp({ type: 'upsert-shape', item: lassoShape });
        setSelectedId(null);
        setShouldSaveHistory(true);
      }
      return;
    }

    if (active.kind === 'shape') {
      const s = active.item;
      let finalized: ShapeData = { ...s };
      if (s.type === 'rectangle') {
        const w = s.width || 0;
        const h = s.height || 0;
        finalized = {
          ...s,
          x: w < 0 ? s.x + w : s.x,
          y: h < 0 ? s.y + h : s.y,
          width: Math.abs(w),
          height: Math.abs(h),
        };
      } else if (s.type === 'quick_arrow' && s.points) {
        let [x1, y1, x2, y2] = s.points;
        if (Math.hypot(x2 - x1, y2 - y1) < 6) {
          // Single-click quick arrow: place a crisp default pointer arrow pointing to the click location
          x1 = x2 >= 48 ? x2 - 38 : x2 + 38;
          y1 = y2 >= 48 ? y2 - 38 : y2 + 38;
        }
        const minX = Math.min(x1, x2);
        const minY = Math.min(y1, y2);
        finalized = {
          ...s,
          x: minX,
          y: minY,
          points: [x1 - minX, y1 - minY, x2 - minX, y2 - minY],
          ownerId: userId,
        };
        setShapes((prev) => [
          ...prev.filter(
            (item) => !(item.type === 'quick_arrow' && (!item.ownerId || item.ownerId === userId))
          ),
          finalized,
        ]);
        sendBoardOp({ type: 'upsert-shape', item: finalized });
        setShouldSaveHistory(true);
        return;
      } else if (s.type === 'line' && s.points) {
        const xs = s.points.filter((_, i) => i % 2 === 0);
        const ys = s.points.filter((_, i) => i % 2 === 1);
        const minX = Math.min(...xs);
        const minY = Math.min(...ys);
        finalized = {
          ...s,
          x: minX,
          y: minY,
          points: s.points.map((p, i) => (i % 2 === 0 ? p - minX : p - minY)),
        };
      }
      setShapes((prev) => [...prev, finalized]);
      sendBoardOp({ type: 'upsert-shape', item: finalized });
      setShouldSaveHistory(true);
      return;
    }

    // If user clicked directly on a quick arrow with the Eraser (without dragging), erase the arrow cleanly
    if (
      active.kind === 'eraser' &&
      !eraserDidDragRef.current &&
      eraserHitQuickArrowIdRef.current
    ) {
      const targetId = eraserHitQuickArrowIdRef.current;
      eraserHitQuickArrowIdRef.current = null;
      setShapes((prev) => prev.filter((s) => s.id !== targetId));
      sendBoardOp({ type: 'delete-item', id: targetId });
      setShouldSaveHistory(true);
      return;
    }
    eraserHitQuickArrowIdRef.current = null;

    // Finalize pen / marker / eraser line
    const l = active.item;
    const rawPts = l.points.length === 2 ? [l.points[0], l.points[1], l.points[0] + 0.1, l.points[1] + 0.1] : l.points;
    let finalizedLine: LineData;
    if (l.tool === TOOLS.ERASER) {
      finalizedLine = { ...l, points: [...rawPts] };
    } else {
      let minX = Infinity;
      let minY = Infinity;
      for (let i = 0; i < rawPts.length; i += 2) {
        if (rawPts[i] < minX) minX = rawPts[i];
        if (rawPts[i + 1] < minY) minY = rawPts[i + 1];
      }
      finalizedLine = {
        ...l,
        x: minX,
        y: minY,
        points: rawPts.map((p, i) => (i % 2 === 0 ? p - minX : p - minY)),
      };
    }

    setLines((prev) => [...prev, finalizedLine]);
    sendBoardOp({ type: 'upsert-line', item: finalizedLine });
    setShouldSaveHistory(true);
  };

  const handleTextSubmit = (e?: React.FocusEvent) => {
    if (e && e.type === 'blur') {
      if (Date.now() - (textInput?._createdAt || 0) < 150) return;
    }
    if (!textInput) return;

    if (effectiveCanWrite) {
      const trimmed = textInput.value.trim();
      if (textInput.id) {
        // Updating an existing text element
        if (trimmed) {
          setTexts((prev) =>
            prev.map((t) => {
              if (t.id === textInput.id) {
                const updated: TextData = {
                  ...t,
                  x: textInput.x,
                  y: textInput.y,
                  text: textInput.value,
                  color: textInput.color || color,
                  fontSize: textInput.fontSize || t.fontSize || textFontSize,
                  fontStyle: textInput.fontStyle || t.fontStyle || 'normal',
                };
                sendBoardOp({ type: 'upsert-text', item: updated });
                return updated;
              }
              return t;
            })
          );
          setShouldSaveHistory(true);
        } else {
          // Empty text on existing element deletes it
          const idToRemove = textInput.id;
          setTexts((prev) => prev.filter((t) => t.id !== idToRemove));
          if (selectedId === idToRemove) setSelectedId(null);
          sendBoardOp({ type: 'delete-item', id: idToRemove });
          setShouldSaveHistory(true);
        }
      } else if (trimmed) {
        // Creating a new text element
        const newText: TextData = {
          id: uuidv4(),
          x: textInput.x,
          y: textInput.y,
          text: textInput.value,
          color: textInput.color || color,
          fontSize: textInput.fontSize || textFontSize,
          fontStyle: textInput.fontStyle || 'normal',
          timestamp: Date.now(),
        };
        setTexts((prev) => [...prev, newText]);
        sendBoardOp({ type: 'upsert-text', item: newText });
        setSelectedId(newText.id);
        setShouldSaveHistory(true);
      }
    }
    setTextInput(null);
  };

  const handleTextAreaKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      setTextInput(null);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleTextSubmit();
    }
  };

  const clearBoard = () => {
    if (!effectiveCanWrite) return;
    images.forEach((m) => {
      if (m.mediaType === 'video' && m.element instanceof HTMLVideoElement) {
        m.element.pause();
      }
    });
    setLines([]);
    setTexts([]);
    setShapes([]);
    setImages([]);
    setSelectedId(null);
    setShouldSaveHistory(true);
    sendBoardOp({ type: 'clear-board' });
  };

  const downloadImage = () => {
    if (stageRef.current) {
      if (mediaTransformerRef.current) mediaTransformerRef.current.hide();
      if (annotationTransformerRef.current) annotationTransformerRef.current.hide();

      const uri = stageRef.current.toDataURL({
        x: stagePos.x,
        y: stagePos.y,
        width: pageWidth * stageScale,
        height: pageHeight * stageScale,
        pixelRatio: 2,
      });

      if (mediaTransformerRef.current) mediaTransformerRef.current.show();
      if (annotationTransformerRef.current) annotationTransformerRef.current.show();

      const link = document.createElement('a');
      link.download = 'whiteboard.png';
      link.href = uri;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    }
  };

  const handleMediaUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!effectiveCanWrite) return;
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';

    if (file.type === 'application/pdf') {
      const url = URL.createObjectURL(file);
      const loadingTask = pdfjsLib.getDocument({ url } as any);
      const pdf = await loadingTask.promise;
      let yOffset = Math.max(40, -stagePos.y / stageScale + 40);
      const addedPages: MediaData[] = [];

      for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
        const page = await pdf.getPage(pageNum);
        const viewport = page.getViewport({ scale: 1.4 });
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        if (!context) continue;
        canvas.height = viewport.height;
        canvas.width = viewport.width;

        await page.render({
          canvasContext: context,
          viewport: viewport,
        } as any).promise;

        const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
        const img = new window.Image();
        img.src = dataUrl;

        await new Promise((resolve) => {
          img.onload = () => {
            const maxW = Math.min(820, baseViewport.width * 0.75);
            const scale = Math.min(maxW / img.width, 1);
            const width = img.width * scale;
            const height = img.height * scale;
            const xPos = Math.max(20, (-stagePos.x + stageSize.width / 2) / stageScale - width / 2);

            const pageItem: MediaData = {
              id: uuidv4(),
              mediaType: 'pdf',
              element: img,
              src: dataUrl,
              x: xPos,
              y: yOffset,
              width,
              height,
              timestamp: Date.now() + pageNum,
              isLocked: true,
            };
            addedPages.push(pageItem);
            const serialized = serializeMediaItem(pageItem);
            if (serialized) sendBoardOp({ type: 'upsert-media', item: serialized });

            yOffset += height + 32;
            resolve(null);
          };
        });
      }

      if (yOffset + 40 > pageHeight) {
        const neededRows = Math.ceil((yOffset + 40) / baseViewport.height);
        const nextRows = Math.min(20, Math.max(pageRows, neededRows));
        setPageRows(nextRows);
        sendBoardOp({ type: 'page-resize', pageCols, pageRows: nextRows });
      }

      setImages((prev) => [...prev, ...addedPages]);
      setShouldSaveHistory(true);
    } else if (file.type.startsWith('video/')) {
      const url = URL.createObjectURL(file);
      const video = document.createElement('video');
      video.src = url;
      video.loop = true;
      video.muted = false;
      video.playsInline = true;
      video.crossOrigin = 'anonymous';
      video.preload = 'auto';

      video.onloadedmetadata = () => {
        video.currentTime = 0.01;
      };

      video.onloadeddata = () => {
        const maxW = 460;
        const vidW = video.videoWidth || 400;
        const vidH = video.videoHeight || 240;
        const scale = Math.min(maxW / vidW, maxW / vidH, 1);
        const width = vidW * scale;
        const height = vidH * scale;
        const pos = getViewportCenterOnPage(width, height);
        const id = uuidv4();

        setImages((prev) => [
          ...prev,
          {
            id,
            mediaType: 'video',
            element: video,
            x: pos.x,
            y: pos.y,
            width,
            height,
            timestamp: Date.now(),
            isLocked: false,
            isPlaying: false,
            isMuted: false,
          },
        ]);
        setTool(TOOLS.SELECT);
        setSelectedId(id);
        setShouldSaveHistory(true);
      };
    } else {
      const img = new window.Image();
      img.src = URL.createObjectURL(file);
      img.onload = () => {
        const maxSize = 360;
        const scale = Math.min(maxSize / img.width, maxSize / img.height, 1);
        const width = img.width * scale;
        const height = img.height * scale;
        const pos = getViewportCenterOnPage(width, height);
        const id = uuidv4();
        const dataUrl = imageToDataUrl(img);

        const mediaItem: MediaData = {
          id,
          mediaType: 'image',
          element: img,
          src: dataUrl,
          x: pos.x,
          y: pos.y,
          width,
          height,
          timestamp: Date.now(),
          isLocked: false,
        };

        setImages((prev) => [...prev, mediaItem]);
        setTool(TOOLS.SELECT);
        setSelectedId(id);
        setShouldSaveHistory(true);

        const serialized = serializeMediaItem(mediaItem);
        if (serialized) sendBoardOp({ type: 'upsert-media', item: serialized });
      };
    }
  };

  const handleDragEnd = useCallback(
    (e: any, id: string, type: 'line' | 'shape' | 'text' | 'image') => {
      e.cancelBubble = true;
      if (!effectiveCanWrite) return;
      const node = e.target;
      const newX = node.x();
      const newY = node.y();

      if (type === 'shape') {
        setShapes((prev) =>
          prev.map((s) => {
            if (s.id === id) {
              const updated = { ...s, x: newX, y: newY };
              sendBoardOp({ type: 'upsert-shape', item: updated });
              return updated;
            }
            return s;
          })
        );
      } else if (type === 'text') {
        setTexts((prev) =>
          prev.map((t) => {
            if (t.id === id) {
              const updated = { ...t, x: newX, y: newY };
              sendBoardOp({ type: 'upsert-text', item: updated });
              return updated;
            }
            return t;
          })
        );
      } else if (type === 'image') {
        setImages((prev) =>
          prev.map((i) => {
            if (i.id === id) {
              const updated = { ...i, x: newX, y: newY };
              const serialized = serializeMediaItem(updated);
              if (serialized) sendBoardOp({ type: 'upsert-media', item: serialized });
              return updated;
            }
            return i;
          })
        );
      } else if (type === 'line') {
        setLines((prev) =>
          prev.map((l) => {
            if (l.id === id) {
              const updated = { ...l, x: newX, y: newY };
              sendBoardOp({ type: 'upsert-line', item: updated });
              return updated;
            }
            return l;
          })
        );
      }
      setShouldSaveHistory(true);
    },
    [effectiveCanWrite, sendBoardOp, serializeMediaItem]
  );

  const handleTransformEnd = useCallback(
    (e: any, id: string, type: 'shape' | 'text' | 'image' | 'line') => {
      e.cancelBubble = true;
      if (!effectiveCanWrite) return;
      const node = e.target;
      const scaleX = node.scaleX();
      const scaleY = node.scaleY();

      node.scaleX(1);
      node.scaleY(1);

      if (type === 'shape') {
        setShapes((prev) =>
          prev.map((s) => {
            if (s.id === id) {
              let updated = { ...s, x: node.x(), y: node.y() };
              if (s.type === 'rectangle' || s.type === 'circle' || s.type === 'ellipse') {
                updated = {
                  ...s,
                  x: node.x(),
                  y: node.y(),
                  width: Math.max(5, (s.width || 0) * scaleX),
                  height: Math.max(5, (s.height || 0) * scaleY),
                };
              } else if ((s.type === 'line' || s.type === 'quick_arrow') && s.points) {
                updated = {
                  ...s,
                  x: node.x(),
                  y: node.y(),
                  points: s.points.map((p, idx) => (idx % 2 === 0 ? p * scaleX : p * scaleY)),
                };
              }
              sendBoardOp({ type: 'upsert-shape', item: updated });
              return updated;
            }
            return s;
          })
        );
      } else if (type === 'text') {
        setTexts((prev) =>
          prev.map((t) => {
            if (t.id === id) {
              const currentFontSize = t.fontSize || 20;
              const maxScale = Math.max(scaleX, scaleY);
              const nextFontSize = Math.max(10, Math.min(120, Math.round(currentFontSize * maxScale)));
              const updated: TextData = {
                ...t,
                x: node.x(),
                y: node.y(),
                rotation: Math.round(node.rotation() || 0),
                fontSize: nextFontSize,
              };
              sendBoardOp({ type: 'upsert-text', item: updated });
              return updated;
            }
            return t;
          })
        );
      } else if (type === 'image') {
        setImages((prev) =>
          prev.map((i) => {
            if (i.id === id) {
              const updated = {
                ...i,
                x: node.x(),
                y: node.y(),
                width: Math.max(24, i.width * scaleX),
                height: Math.max(24, i.height * scaleY),
              };
              const serialized = serializeMediaItem(updated);
              if (serialized) sendBoardOp({ type: 'upsert-media', item: serialized });
              return updated;
            }
            return i;
          })
        );
      } else if (type === 'line') {
        setLines((prev) =>
          prev.map((l) => {
            if (l.id === id) {
              const newPoints = l.points.map((p, i) => (i % 2 === 0 ? p * scaleX : p * scaleY));
              const updated = { ...l, x: node.x(), y: node.y(), points: newPoints };
              sendBoardOp({ type: 'upsert-line', item: updated });
              return updated;
            }
            return l;
          })
        );
      }

      setShouldSaveHistory(true);
    },
    [effectiveCanWrite, sendBoardOp, serializeMediaItem]
  );

  const handleSelectItem = useCallback((id: string) => {
    setSelectedId(id);
  }, []);

  const handleDblClickMedia = useCallback(
    (media: MediaData) => {
      if (media.mediaType === 'video') {
        toggleVideoPlay(media.id);
      } else {
        toggleLockItem(media.id);
      }
    },
    [toggleVideoPlay, toggleLockItem]
  );

  const sortedMedia = useMemo(
    () => [...images].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0)),
    [images]
  );

  const sortedElements = useMemo(() => {
    const merged: Array<
      | { type: 'lineItem'; item: LineData }
      | { type: 'shapeItem'; item: ShapeData }
      | { type: 'textItem'; item: TextData }
    > = [
      ...lines.map((l) => ({ type: 'lineItem' as const, item: l })),
      ...shapes.map((s) => ({ type: 'shapeItem' as const, item: s })),
      ...texts.map((t) => ({ type: 'textItem' as const, item: t })),
    ];
    merged.sort((a, b) => (a.item.timestamp || 0) - (b.item.timestamp || 0));
    return merged;
  }, [lines, shapes, texts]);

  const bringToFront = (id: string) => {
    if (!effectiveCanWrite) return;
    const maxTimestamp = Math.max(
      ...lines.map((l) => l.timestamp),
      ...shapes.map((s) => s.timestamp),
      ...texts.map((t) => t.timestamp),
      ...images.map((i) => i.timestamp),
      0
    );
    const nextTs = maxTimestamp + 1;
    setLines((prev) =>
      prev.map((l) => {
        if (l.id === id) {
          const updated = { ...l, timestamp: nextTs };
          sendBoardOp({ type: 'upsert-line', item: updated });
          return updated;
        }
        return l;
      })
    );
    setShapes((prev) =>
      prev.map((s) => {
        if (s.id === id) {
          const updated = { ...s, timestamp: nextTs };
          sendBoardOp({ type: 'upsert-shape', item: updated });
          return updated;
        }
        return s;
      })
    );
    setTexts((prev) =>
      prev.map((t) => {
        if (t.id === id) {
          const updated = { ...t, timestamp: nextTs };
          sendBoardOp({ type: 'upsert-text', item: updated });
          return updated;
        }
        return t;
      })
    );
    setImages((prev) =>
      prev.map((i) => {
        if (i.id === id) {
          const updated = { ...i, timestamp: nextTs };
          const serialized = serializeMediaItem(updated);
          if (serialized) sendBoardOp({ type: 'upsert-media', item: serialized });
          return updated;
        }
        return i;
      })
    );
    setShouldSaveHistory(true);
  };

  const sendToBack = (id: string) => {
    if (!effectiveCanWrite) return;
    const minTimestamp = Math.min(
      ...lines.map((l) => l.timestamp),
      ...shapes.map((s) => s.timestamp),
      ...texts.map((t) => t.timestamp),
      ...images.map((i) => i.timestamp),
      Date.now()
    );
    const nextTs = minTimestamp - 1;
    setLines((prev) =>
      prev.map((l) => {
        if (l.id === id) {
          const updated = { ...l, timestamp: nextTs };
          sendBoardOp({ type: 'upsert-line', item: updated });
          return updated;
        }
        return l;
      })
    );
    setShapes((prev) =>
      prev.map((s) => {
        if (s.id === id) {
          const updated = { ...s, timestamp: nextTs };
          sendBoardOp({ type: 'upsert-shape', item: updated });
          return updated;
        }
        return s;
      })
    );
    setTexts((prev) =>
      prev.map((t) => {
        if (t.id === id) {
          const updated = { ...t, timestamp: nextTs };
          sendBoardOp({ type: 'upsert-text', item: updated });
          return updated;
        }
        return t;
      })
    );
    setImages((prev) =>
      prev.map((i) => {
        if (i.id === id) {
          const updated = { ...i, timestamp: nextTs };
          const serialized = serializeMediaItem(updated);
          if (serialized) sendBoardOp({ type: 'upsert-media', item: serialized });
          return updated;
        }
        return i;
      })
    );
    setShouldSaveHistory(true);
  };

  const copyShareInfo = (type: 'link' | 'code') => {
    if (!roomCode) return;
    const text =
      type === 'link'
        ? `${window.location.origin}${window.location.pathname}?room=${roomCode}`
        : roomCode;
    navigator.clipboard.writeText(text);
    setCopiedType(type);
    setTimeout(() => setCopiedType(null), 2000);
  };

  const selectedMedia = images.find((i) => i.id === selectedId);
  const selectedShape = shapes.find((s) => s.id === selectedId);
  const selectedText = texts.find((t) => t.id === selectedId);
  const selectedLine = lines.find((l) => l.id === selectedId);
  const selectedEntity: any = selectedMedia || selectedShape || selectedText || selectedLine;

  const handleColorSelect = (nextColor: string) => {
    if (!effectiveCanWrite) return;
    setColor(nextColor);
    if (textInput) {
      setTextInput((prev) => (prev ? { ...prev, color: nextColor } : null));
    }
    if (!selectedId) return;

    if (selectedLine && !selectedLine.isLocked && selectedLine.tool !== TOOLS.ERASER) {
      setLines((prev) =>
        prev.map((l) => {
          if (l.id === selectedId) {
            const updated = { ...l, color: nextColor };
            sendBoardOp({ type: 'upsert-line', item: updated });
            return updated;
          }
          return l;
        })
      );
      setShouldSaveHistory(true);
    } else if (selectedShape && !selectedShape.isLocked && selectedShape.type !== 'area_eraser') {
      setShapes((prev) =>
        prev.map((s) => {
          if (s.id === selectedId) {
            const updated = { ...s, color: nextColor };
            sendBoardOp({ type: 'upsert-shape', item: updated });
            return updated;
          }
          return s;
        })
      );
      setShouldSaveHistory(true);
    } else if (selectedText && !selectedText.isLocked) {
      setTexts((prev) =>
        prev.map((t) => {
          if (t.id === selectedId) {
            const updated = { ...t, color: nextColor };
            sendBoardOp({ type: 'upsert-text', item: updated });
            return updated;
          }
          return t;
        })
      );
      setShouldSaveHistory(true);
    }
  };

  const handleStrokeOrFontSizeChange = (nextVal: number) => {
    if (!effectiveCanWrite) return;
    if (selectedText && !selectedText.isLocked) {
      const nextFontSize = Math.max(10, Math.min(96, nextVal));
      setTextFontSize(nextFontSize);
      setTexts((prev) =>
        prev.map((t) => {
          if (t.id === selectedId) {
            const updated = { ...t, fontSize: nextFontSize };
            sendBoardOp({ type: 'upsert-text', item: updated }, true);
            return updated;
          }
          return t;
        })
      );
      setShouldSaveHistory(true);
      return;
    }

    if (tool === TOOLS.TEXT) {
      setTextFontSize(Math.max(10, Math.min(96, nextVal)));
      return;
    }

    setPenThickness(nextVal);

    if (selectedLine && !selectedLine.isLocked) {
      setLines((prev) =>
        prev.map((l) => {
          if (l.id === selectedId) {
            const updated = { ...l, strokeWidth: nextVal };
            sendBoardOp({ type: 'upsert-line', item: updated }, true);
            return updated;
          }
          return l;
        })
      );
      setShouldSaveHistory(true);
    } else if (selectedShape && !selectedShape.isLocked) {
      setShapes((prev) =>
        prev.map((s) => {
          if (s.id === selectedId) {
            const updated = { ...s, strokeWidth: nextVal };
            sendBoardOp({ type: 'upsert-shape', item: updated }, true);
            return updated;
          }
          return s;
        })
      );
      setShouldSaveHistory(true);
    }
  };

  return (
    <div className="relative w-full h-screen bg-slate-200 overflow-hidden flex flex-col select-none">
      {/* Top Toolbar */}
      <div className="absolute top-3 left-1/2 transform -translate-x-1/2 bg-white/95 backdrop-blur shadow-md rounded-xl p-1.5 flex items-center gap-1 z-20 border border-gray-200">
        {/* Undo / Redo */}
        <div className="flex items-center gap-0.5 pr-1 border-r border-gray-200">
          <button
            onClick={undo}
            disabled={historyStep === 0 || !effectiveCanWrite}
            className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-600 transition-colors disabled:opacity-30"
            title="Undo (Ctrl+Z)"
          >
            <Undo size={18} />
          </button>
          <button
            onClick={redo}
            disabled={historyStep === history.length - 1 || !effectiveCanWrite}
            className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-600 transition-colors disabled:opacity-30"
            title="Redo (Ctrl+Y)"
          >
            <Redo size={18} />
          </button>
        </div>

        {/* Drawing & Selection Tools */}
        <div className="flex items-center gap-0.5 pr-1 border-r border-gray-200">
          <button
            onClick={() => {
              const nextLocked = !isPageLocked;
              setIsPageLocked(nextLocked);
              if (nextLocked && tool === TOOLS.PAN && effectiveCanWrite) {
                setTool(TOOLS.PEN);
              }
            }}
            className={`p-1.5 rounded-lg transition-colors ${
              isPageLocked ? 'bg-amber-100 text-amber-700' : 'hover:bg-gray-100 text-gray-600'
            }`}
            title={isPageLocked ? 'Page Locked (Click to unlock)' : 'Page Unlocked (Click to lock)'}
          >
            {isPageLocked ? <Lock size={18} /> : <Unlock size={18} />}
          </button>
          <button
            onClick={() => {
              setIsPageLocked(false);
              setTool(TOOLS.PAN);
            }}
            className={`p-1.5 rounded-lg transition-colors ${
              tool === TOOLS.PAN ? 'bg-blue-100 text-blue-600' : 'hover:bg-gray-100 text-gray-600'
            }`}
            title="Pan"
          >
            <Hand size={18} />
          </button>
          <button
            onClick={() => effectiveCanWrite && setTool(TOOLS.SELECT)}
            disabled={!effectiveCanWrite}
            className={`p-1.5 rounded-lg transition-colors disabled:opacity-30 ${
              tool === TOOLS.SELECT ? 'bg-blue-100 text-blue-600' : 'hover:bg-gray-100 text-gray-600'
            }`}
            title="Select (V)"
          >
            <MousePointer2 size={18} />
          </button>
          <button
            onClick={() => effectiveCanWrite && setTool(TOOLS.PEN)}
            disabled={!effectiveCanWrite}
            className={`p-1.5 rounded-lg transition-colors disabled:opacity-30 ${
              tool === TOOLS.PEN ? 'bg-blue-100 text-blue-600' : 'hover:bg-gray-100 text-gray-600'
            }`}
            title="Pen (P)"
          >
            <Pen size={18} />
          </button>
          <button
            onClick={() => effectiveCanWrite && setTool(TOOLS.MARKER)}
            disabled={!effectiveCanWrite}
            className={`p-1.5 rounded-lg transition-colors disabled:opacity-30 ${
              tool === TOOLS.MARKER ? 'bg-blue-100 text-blue-600' : 'hover:bg-gray-100 text-gray-600'
            }`}
            title="Marker (M)"
          >
            <Highlighter size={18} />
          </button>
          <button
            onClick={() => effectiveCanWrite && setTool(TOOLS.ERASER)}
            disabled={!effectiveCanWrite}
            className={`p-1.5 rounded-lg transition-colors disabled:opacity-30 ${
              tool === TOOLS.ERASER ? 'bg-blue-100 text-blue-600' : 'hover:bg-gray-100 text-gray-600'
            }`}
            title="Eraser (E)"
          >
            <Eraser size={18} />
          </button>
          <button
            onClick={() => effectiveCanWrite && setTool(TOOLS.AREA_ERASER)}
            disabled={!effectiveCanWrite}
            className={`p-1.5 rounded-lg transition-colors disabled:opacity-30 ${
              tool === TOOLS.AREA_ERASER ? 'bg-blue-100 text-blue-600' : 'hover:bg-gray-100 text-gray-600'
            }`}
            title="Area Eraser (R)"
          >
            <Scissors size={18} />
          </button>
          <button
            onClick={() => effectiveCanWrite && setTool(TOOLS.TEXT)}
            disabled={!effectiveCanWrite}
            className={`p-1.5 rounded-lg transition-colors disabled:opacity-30 ${
              tool === TOOLS.TEXT ? 'bg-blue-100 text-blue-600' : 'hover:bg-gray-100 text-gray-600'
            }`}
            title="Text (T)"
          >
            <Type size={18} />
          </button>
          <button
            onClick={() => effectiveCanWrite && setTool(TOOLS.LINE)}
            disabled={!effectiveCanWrite}
            className={`p-1.5 rounded-lg transition-colors disabled:opacity-30 ${
              tool === TOOLS.LINE ? 'bg-blue-100 text-blue-600' : 'hover:bg-gray-100 text-gray-600'
            }`}
            title="Line (L)"
          >
            <Minus size={18} />
          </button>
          <button
            onClick={() => effectiveCanWrite && setTool(TOOLS.QUICK_ARROW)}
            disabled={!effectiveCanWrite}
            className={`p-1.5 rounded-lg transition-colors disabled:opacity-30 ${
              tool === TOOLS.QUICK_ARROW
                ? 'bg-blue-100 text-blue-600'
                : 'hover:bg-gray-100 text-gray-600'
            }`}
            title="Quick Arrow (Q) — Replaces previous arrow"
          >
            <ArrowUpRight size={18} />
          </button>
          <button
            onClick={() => effectiveCanWrite && setTool(TOOLS.RECTANGLE)}
            disabled={!effectiveCanWrite}
            className={`p-1.5 rounded-lg transition-colors disabled:opacity-30 ${
              tool === TOOLS.RECTANGLE ? 'bg-blue-100 text-blue-600' : 'hover:bg-gray-100 text-gray-600'
            }`}
            title="Rectangle / Polygon (A)"
          >
            <Square size={18} />
          </button>
          <button
            onClick={() => effectiveCanWrite && setTool(TOOLS.CIRCLE)}
            disabled={!effectiveCanWrite}
            className={`p-1.5 rounded-lg transition-colors disabled:opacity-30 ${
              tool === TOOLS.CIRCLE ? 'bg-blue-100 text-blue-600' : 'hover:bg-gray-100 text-gray-600'
            }`}
            title="Circle / Ellipse (C)"
          >
            <Circle size={18} />
          </button>
          <label
            className={`p-1.5 rounded-lg transition-colors ${
              effectiveCanWrite
                ? 'hover:bg-gray-100 text-gray-600 cursor-pointer'
                : 'opacity-30 pointer-events-none text-gray-400'
            }`}
            title="Upload PDF, Image, or Video"
          >
            <ImageIcon size={18} />
            <input
              type="file"
              accept="image/*,video/*,application/pdf"
              className="hidden"
              disabled={!effectiveCanWrite}
              onChange={handleMediaUpload}
            />
          </label>
        </div>

        {/* Color Palette */}
        <div className="flex items-center gap-1.5 px-1.5 border-r border-gray-200">
          {COLORS.map((c) => {
            const activeItemColor =
              selectedText?.color || selectedShape?.color || selectedLine?.color || color;
            return (
              <button
                key={c}
                onClick={() => handleColorSelect(c)}
                disabled={!effectiveCanWrite}
                className={`w-5 h-5 rounded-full border-2 transition-transform hover:scale-110 disabled:opacity-40 ${
                  activeItemColor === c ? 'border-gray-400 scale-110' : 'border-transparent'
                }`}
                style={{ backgroundColor: c }}
                title={`Color ${c}`}
              />
            );
          })}
        </div>

        {/* Compact Page Expansion Buttons (+100% VH & +100% VW) */}
        <div className="flex items-center gap-0.5 pr-1 border-r border-gray-200">
          <button
            onClick={expandVertically}
            disabled={!effectiveCanWrite}
            className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-600 transition-colors disabled:opacity-30"
            title={`Expand Vertically +100% VH (${pageRows * 100}% VH)`}
          >
            <ArrowDownToLine size={18} />
          </button>
          <button
            onClick={expandHorizontally}
            disabled={!effectiveCanWrite}
            className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-600 transition-colors disabled:opacity-30"
            title={`Expand Horizontally +100% VW (${pageCols * 100}% VW)`}
          >
            <ArrowRightToLine size={18} />
          </button>
        </div>

        {/* Board Actions & Live Collaboration Button */}
        <div className="flex items-center gap-0.5">
          {selectedId && effectiveCanWrite && (
            <button
              onClick={deleteSelected}
              className="p-1.5 rounded-lg hover:bg-red-50 text-gray-600 hover:text-red-600 transition-colors"
              title="Delete Selected"
            >
              <X size={18} />
            </button>
          )}
          <button
            onClick={clearBoard}
            disabled={!effectiveCanWrite}
            className="p-1.5 rounded-lg hover:bg-red-50 text-gray-600 hover:text-red-600 transition-colors disabled:opacity-30"
            title="Clear Board"
          >
            <Trash2 size={18} />
          </button>
          <button
            onClick={downloadImage}
            className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-600 transition-colors"
            title="Download"
          >
            <Download size={18} />
          </button>

          {/* Compact Live Host / Share / Permissions Button */}
          <button
            onClick={() => setShowCollabPanel((prev) => !prev)}
            className={`p-1.5 rounded-lg flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 ${
              roomCode
                ? syncStatus === 'reconnecting'
                  ? 'bg-amber-600 text-white hover:bg-amber-700'
                  : 'bg-blue-600 text-white hover:bg-blue-700'
                : showCollabPanel
                ? 'bg-blue-100 text-blue-600'
                : 'hover:bg-gray-100 text-gray-600'
            }`}
            title={
              roomCode
                ? `Live Session (${roomCode}) — ${syncStatus === 'reconnecting' ? 'Reconnecting...' : 'Connected'}`
                : 'Host or Join Live Board'
            }
          >
            <Users size={18} />
            {roomCode && (
              <span className="text-xs font-mono tabular-nums font-semibold pr-0.5">
                {participants.length}
              </span>
            )}
            {roomCode && syncStatus === 'reconnecting' && (
              <span className="w-1.5 h-1.5 rounded-full bg-white animate-ping" />
            )}
          </button>
        </div>

        {/* Guest View-Only Status Indicator */}
        {roomCode && !effectiveCanWrite && (
          <div
            className="flex items-center gap-1 pl-1.5 border-l border-gray-200 text-xs font-medium text-amber-700 whitespace-nowrap shrink-0"
            title="Wait for the host to grant you write permission"
          >
            <Eye size={14} />
            <span>View Only</span>
          </div>
        )}

        {effectiveCanWrite &&
          (tool === TOOLS.PEN ||
            tool === TOOLS.LINE ||
            tool === TOOLS.QUICK_ARROW ||
            tool === TOOLS.RECTANGLE ||
            tool === TOOLS.CIRCLE ||
            tool === TOOLS.TEXT ||
            selectedLine ||
            selectedShape ||
            selectedText) && (
            <div className="flex items-center gap-1.5 pl-1.5 border-l border-gray-200">
              <span className="text-[10px] text-gray-400 uppercase font-bold tracking-wider">
                {selectedText || tool === TOOLS.TEXT ? 'Size' : 'Width'}
              </span>
              <input
                type="range"
                min={selectedText || tool === TOOLS.TEXT ? 12 : 1}
                max={selectedText || tool === TOOLS.TEXT ? 72 : 20}
                value={
                  selectedText
                    ? Math.round(selectedText.fontSize)
                    : tool === TOOLS.TEXT
                    ? textFontSize
                    : selectedShape
                    ? Math.round(selectedShape.strokeWidth)
                    : selectedLine
                    ? Math.round(selectedLine.strokeWidth)
                    : penThickness
                }
                onChange={(e) => handleStrokeOrFontSizeChange(Number(e.target.value))}
                className="w-20 accent-blue-500"
                title={
                  selectedText || tool === TOOLS.TEXT
                    ? `Text Size: ${selectedText ? Math.round(selectedText.fontSize) : textFontSize}px`
                    : `Stroke Size: ${
                        selectedShape?.strokeWidth || selectedLine?.strokeWidth || penThickness
                      }px`
                }
              />
              <span className="text-xs text-gray-500 font-mono w-6 text-center">
                {selectedText
                  ? `${Math.round(selectedText.fontSize)}`
                  : tool === TOOLS.TEXT
                  ? `${textFontSize}`
                  : `${selectedShape?.strokeWidth || selectedLine?.strokeWidth || penThickness}`}
              </span>
            </div>
          )}
      </div>

      {/* Collaboration & Permissions Popover */}
      {showCollabPanel && (
        <div className="absolute top-16 left-1/2 transform -translate-x-1/2 w-80 bg-white/95 backdrop-blur shadow-xl rounded-xl border border-slate-200 p-4 z-30 text-slate-900">
          <div className="flex items-center justify-between pb-3 border-b border-slate-200">
            <h3 className="text-sm font-semibold text-slate-900">
              {roomCode ? 'Live Session & Permissions' : 'Host or Join Board'}
            </h3>
            <button
              onClick={() => setShowCollabPanel(false)}
              className="p-1 rounded-md hover:bg-slate-100 text-slate-500"
              title="Close"
            >
              <X size={15} />
            </button>
          </div>

          {!roomCode ? (
            <div className="pt-3 space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Your Display Name</label>
                <input
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Enter your name..."
                  maxLength={32}
                  className="w-full px-3 py-1.5 text-sm rounded-lg border border-slate-300 focus:outline-none focus:border-blue-600"
                />
              </div>

              <button
                onClick={() => connectToSession('create')}
                disabled={isConnectingRoom}
                className="w-full py-2 px-4 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold rounded-lg transition-colors whitespace-nowrap"
              >
                {isConnectingRoom ? 'Starting Session...' : 'Host Live Board'}
              </button>

              <div className="pt-3 border-t border-slate-200">
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Join Existing Room Code
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={joinCodeInput}
                    onChange={(e) => setJoinCodeInput(e.target.value.toUpperCase())}
                    placeholder="6-digit code"
                    maxLength={8}
                    className="flex-1 px-3 py-1.5 text-sm font-mono uppercase rounded-lg border border-slate-300 focus:outline-none focus:border-blue-600"
                  />
                  <button
                    onClick={() => {
                      if (joinCodeInput.trim()) {
                        connectToSession('join', joinCodeInput.trim());
                      }
                    }}
                    disabled={!joinCodeInput.trim() || isConnectingRoom}
                    className="py-2 px-3 bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-white text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    Join
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="pt-3 space-y-3">
              {/* Room Code, Live Sync Status & Share Actions */}
              <div className="flex items-center justify-between bg-slate-50 px-3 py-2 rounded-lg border border-slate-200">
                <div>
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px] text-slate-500">Room Code</span>
                    <span
                      className={`inline-flex items-center gap-1 px-1.5 py-0.2 rounded text-[10px] font-medium ${
                        syncStatus === 'connected'
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-amber-100 text-amber-800 animate-pulse'
                      }`}
                      title={
                        syncStatus === 'connected'
                          ? 'Real-time sync active'
                          : 'Re-establishing live real-time connection...'
                      }
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          syncStatus === 'connected' ? 'bg-emerald-500' : 'bg-amber-500'
                        }`}
                      />
                      {syncStatus === 'connected' ? 'Live' : 'Reconnecting...'}
                    </span>
                  </div>
                  <div className="text-sm font-mono tabular-nums font-semibold tracking-wider text-slate-900">
                    {roomCode}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  {syncStatus === 'reconnecting' && (
                    <button
                      onClick={() => {
                        if (roomCode) subscribeToRoom(roomCode, isHostRef.current);
                      }}
                      className="px-2 py-1 text-[11px] font-medium bg-amber-600 hover:bg-amber-700 text-white rounded-md transition-colors"
                      title="Force reconnect live sync"
                    >
                      Retry
                    </button>
                  )}
                  <button
                    onClick={() => copyShareInfo('code')}
                    className="px-2.5 py-1.5 text-xs font-medium bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 rounded-md flex items-center gap-1 transition-colors whitespace-nowrap shrink-0"
                    title="Copy Room Code"
                  >
                    {copiedType === 'code' ? <Check size={13} className="text-emerald-600" /> : <Copy size={13} />}
                    <span>{copiedType === 'code' ? 'Copied' : 'Code'}</span>
                  </button>
                  <button
                    onClick={() => copyShareInfo('link')}
                    className="px-2.5 py-1.5 text-xs font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-md flex items-center gap-1 transition-colors whitespace-nowrap shrink-0"
                    title="Copy Shareable Invite Link"
                  >
                    {copiedType === 'link' ? <Check size={13} /> : <Copy size={13} />}
                    <span>{copiedType === 'link' ? 'Copied' : 'Share Link'}</span>
                  </button>
                </div>
              </div>

              {/* Host Global Lock Control */}
              {isHost && (
                <div className="flex items-center justify-between py-2 px-1 border-b border-slate-200">
                  <div className="text-xs">
                    <div className="font-semibold text-slate-800">Lock All Guests</div>
                    <div className="text-[11px] text-slate-500">Force View-Only for everyone</div>
                  </div>
                  <button
                    onClick={() => handleToggleGlobalLock(!allGuestsLocked)}
                    className={`px-2.5 py-1.5 rounded-md text-xs font-semibold flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 ${
                      allGuestsLocked
                        ? 'bg-amber-100 text-amber-800 border border-amber-300'
                        : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                    }`}
                  >
                    {allGuestsLocked ? <Lock size={13} /> : <Unlock size={13} />}
                    <span>{allGuestsLocked ? 'All Locked' : 'Unlocked'}</span>
                  </button>
                </div>
              )}

              {/* Active Participants & Individual Write Permissions */}
              <div>
                <div className="flex items-center justify-between text-xs text-slate-500 mb-1.5">
                  <span>Participants ({participants.length})</span>
                  <span>Permission</span>
                </div>
                <div className="max-h-48 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-lg">
                  {participants.map((p) => {
                    const isMe = p.userId === userId;
                    return (
                      <div
                        key={p.userId}
                        className="h-9 px-2.5 flex items-center justify-between gap-2 text-xs hover:bg-slate-50"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: p.color }}
                          />
                          <span className="font-medium text-slate-800 truncate">
                            {p.name}
                            {isMe ? ' (You)' : ''}
                          </span>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          {p.isHost ? (
                            <span className="text-[11px] text-slate-500 flex items-center gap-1 px-1.5">
                              <Shield size={12} className="text-blue-600" />
                              <span>Host</span>
                            </span>
                          ) : isHost ? (
                            <>
                              <button
                                onClick={() => handleToggleUserWrite(p.userId, !p.canWrite)}
                                className={`px-2 py-1 rounded text-[11px] font-medium flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 ${
                                  p.effectiveCanWrite
                                    ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200'
                                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                                }`}
                                title={
                                  p.canWrite
                                    ? 'Click to revoke write permission (switch to View-Only)'
                                    : 'Click to grant write permission'
                                }
                              >
                                {p.effectiveCanWrite ? <Edit3 size={11} /> : <Eye size={11} />}
                                <span>{p.effectiveCanWrite ? 'Can Write' : 'View Only'}</span>
                              </button>
                              <button
                                onClick={() => handleKickParticipant(p.userId)}
                                className="p-1 rounded hover:bg-red-50 text-slate-400 hover:text-red-600 transition-colors"
                                title={`Remove ${p.name} from board`}
                              >
                                <UserX size={13} />
                              </button>
                            </>
                          ) : (
                            <span className="text-[11px] text-slate-500 flex items-center gap-1 px-1.5">
                              {p.effectiveCanWrite ? (
                                <>
                                  <Edit3 size={11} className="text-emerald-600" />
                                  <span>Can Write</span>
                                </>
                              ) : (
                                <>
                                  <Eye size={11} className="text-amber-600" />
                                  <span>View Only</span>
                                </>
                              )}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <button
                onClick={() => leaveSession(true)}
                className="w-full py-1.5 px-3 text-xs font-medium text-red-600 hover:bg-red-50 rounded-lg flex items-center justify-center gap-1.5 transition-colors"
              >
                <LogOut size={14} />
                <span>Leave Session</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* Join Shared Room Prompt Modal (when opening ?room=CODE link) */}
      {pendingUrlRoom && !roomCode && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-xl border border-slate-200 p-5 w-full max-w-sm space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900">Join Shared Whiteboard</h2>
              <button
                onClick={() => setPendingUrlRoom(null)}
                className="p-1 rounded-md hover:bg-slate-100 text-slate-500"
              >
                <X size={16} />
              </button>
            </div>
            <p className="text-xs text-slate-600">
              You are joining room <span className="font-mono font-semibold text-slate-900">{pendingUrlRoom}</span>.
              Guests join in View-Only mode until the host grants write permission.
            </p>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Your Display Name</label>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    connectToSession('join', pendingUrlRoom, displayName || 'Guest');
                  }
                }}
                placeholder="Enter your name..."
                autoFocus
                maxLength={32}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 focus:outline-none focus:border-blue-600"
              />
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                onClick={() => setPendingUrlRoom(null)}
                className="px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg"
              >
                Cancel
              </button>
              <button
                onClick={() => connectToSession('join', pendingUrlRoom, displayName || 'Guest')}
                disabled={isConnectingRoom}
                className="px-4 py-2 text-xs font-semibold bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-lg"
              >
                {isConnectingRoom ? 'Joining...' : 'Join Board'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast Notification */}
      {toastMessage && (
        <div className="absolute bottom-5 left-1/2 transform -translate-x-1/2 bg-slate-900 text-white text-xs font-medium px-3.5 py-2 rounded-lg shadow-lg z-40 pointer-events-none">
          {toastMessage}
        </div>
      )}

      {/* Compact Icon-Only Floating Bar for Selected Element */}
      {effectiveCanWrite && (tool === TOOLS.SELECT || (tool === TOOLS.TEXT && selectedText)) && selectedEntity && !textInput && (
        <div
          className="absolute z-30 bg-white shadow-lg rounded-lg p-1 border border-gray-200 flex items-center gap-1"
          style={{
            left: Math.max(
              12,
              Math.min(
                stageSize.width - 240,
                (selectedEntity.x || 0) * stageScale + stagePos.x
              )
            ),
            top: Math.max(
              60,
              Math.min(
                stageSize.height - 48,
                (selectedEntity.y || 0) * stageScale + stagePos.y - 44
              )
            ),
          }}
        >
          {selectedText && !selectedText.isLocked && (
            <>
              <button
                onClick={() => startEditingText(selectedText)}
                className="flex items-center gap-1 px-2 py-1 rounded bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-semibold"
                title="Edit Text (or Double-Click / Enter)"
              >
                <Edit3 size={13} />
                <span>Edit</span>
              </button>
              <button
                onClick={() => toggleTextBold(selectedText.id)}
                className={`px-2 py-1 rounded text-xs font-bold transition-colors ${
                  selectedText.fontStyle === 'bold'
                    ? 'bg-blue-600 text-white'
                    : 'hover:bg-gray-100 text-gray-700'
                }`}
                title="Bold (Ctrl+B)"
              >
                B
              </button>
              <div className="flex items-center gap-0.5 border-l border-r border-gray-200 px-1">
                <button
                  onClick={() => handleStrokeOrFontSizeChange(Math.max(10, selectedText.fontSize - 4))}
                  className="px-1.5 py-0.5 text-xs text-gray-600 hover:bg-gray-100 rounded font-bold"
                  title="Decrease font size"
                >
                  -
                </button>
                <span className="text-[11px] font-mono font-semibold text-gray-700 min-w-[28px] text-center">
                  {Math.round(selectedText.fontSize)}px
                </span>
                <button
                  onClick={() => handleStrokeOrFontSizeChange(Math.min(96, selectedText.fontSize + 4))}
                  className="px-1.5 py-0.5 text-xs text-gray-600 hover:bg-gray-100 rounded font-bold"
                  title="Increase font size"
                >
                  +
                </button>
              </div>
            </>
          )}

          {selectedMedia?.mediaType === 'video' && (
            <>
              <button
                onClick={() => toggleVideoPlay(selectedMedia.id)}
                className="p-1.5 rounded hover:bg-gray-100 text-gray-700"
                title={selectedMedia.isPlaying ? 'Pause' : 'Play'}
              >
                {selectedMedia.isPlaying ? <Pause size={14} /> : <Play size={14} />}
              </button>
              <button
                onClick={() => toggleVideoMute(selectedMedia.id)}
                className="p-1.5 rounded hover:bg-gray-100 text-gray-700"
                title={selectedMedia.isMuted ? 'Unmute' : 'Mute'}
              >
                {selectedMedia.isMuted ? <VolumeX size={14} /> : <Volume2 size={14} />}
              </button>
            </>
          )}

          <button
            onClick={duplicateSelected}
            className="p-1.5 rounded hover:bg-gray-100 text-gray-700"
            title="Duplicate (Ctrl+D)"
          >
            <Copy size={14} />
          </button>

          <button
            onClick={() => toggleLockItem(selectedEntity.id)}
            className={`p-1.5 rounded transition-colors ${
              selectedEntity.isLocked
                ? 'bg-amber-100 text-amber-700'
                : 'hover:bg-gray-100 text-gray-700'
            }`}
            title={selectedEntity.isLocked ? 'Unlock Element' : 'Lock Element'}
          >
            {selectedEntity.isLocked ? <Lock size={14} /> : <Unlock size={14} />}
          </button>

          <button
            onClick={() => bringToFront(selectedEntity.id)}
            className="p-1.5 rounded hover:bg-gray-100 text-gray-700"
            title="Bring to Front"
          >
            <Layers size={14} />
          </button>

          <button
            onClick={deleteSelected}
            className="p-1.5 rounded hover:bg-red-50 text-red-600"
            title="Delete"
          >
            <Trash2 size={14} />
          </button>
        </div>
      )}

      {/* Canvas Container */}
      <div
        className={`flex-1 w-full h-full relative touch-none ${
          !effectiveCanWrite
            ? 'cursor-default'
            : tool === TOOLS.PAN
            ? !isPageLocked
              ? 'cursor-grab active:cursor-grabbing'
              : 'cursor-default'
            : tool === TOOLS.SELECT
            ? 'cursor-default'
            : tool === TOOLS.TEXT
            ? 'cursor-text'
            : 'cursor-crosshair'
        }`}
        ref={containerRef}
      >
        <Stage
          width={stageSize.width}
          height={stageSize.height}
          x={stagePos.x}
          y={stagePos.y}
          scaleX={stageScale}
          scaleY={stageScale}
          draggable={tool === TOOLS.PAN && !isPageLocked}
          dragBoundFunc={(pos) => clampStagePos(pos)}
          onDragMove={(e) => {
            if (e.target === e.target.getStage()) {
              const clamped = clampStagePos({ x: e.target.x(), y: e.target.y() });
              e.target.position(clamped);
              stageTransformRef.current = { x: clamped.x, y: clamped.y, scale: stageScale };
            }
          }}
          onDragEnd={(e) => {
            if (e.target === e.target.getStage()) {
              setStagePos(clampStagePos({ x: e.target.x(), y: e.target.y() }));
            }
          }}
          onWheel={(e) => {
            e.evt.preventDefault();
            if (isPageLocked) return;

            const stage = e.target.getStage();
            if (!stage) return;

            if (e.evt.ctrlKey || e.evt.metaKey) {
              const scaleBy = 1.05;
              const oldScale = stage.scaleX();
              const pointer = stage.getPointerPosition();
              if (!pointer) return;
              const mousePointTo = {
                x: (pointer.x - stage.x()) / oldScale,
                y: (pointer.y - stage.y()) / oldScale,
              };
              const unclampedScale = e.evt.deltaY < 0 ? oldScale * scaleBy : oldScale / scaleBy;
              const newScale = Math.max(0.5, Math.min(3, unclampedScale));
              const nextPos = {
                x: pointer.x - mousePointTo.x * newScale,
                y: pointer.y - mousePointTo.y * newScale,
              };
              setStageScale(newScale);
              setStagePos(clampStagePos(nextPos, newScale));
            } else {
              setStagePos((prev) =>
                clampStagePos({
                  x: prev.x - e.evt.deltaX,
                  y: prev.y - e.evt.deltaY,
                })
              );
            }
          }}
          onContextMenu={handleContextMenu}
          onPointerDown={handleMouseDown}
          onPointerMove={handleMouseMove}
          onPointerUp={handleMouseUp}
          onPointerLeave={handleMouseLeave}
          onDblClick={(e) => {
            if (!effectiveCanWrite) return;
            const stage = stageRef.current;
            if (!stage) return;
            const pos = getStagePointerPos(stage);
            if (!pos) return;
            const hitText = texts.find((t) => {
              const w = (t.text.length * (t.fontSize || 20) * 0.6) + 30;
              const h = ((t.fontSize || 20) * 1.5) + 20;
              return pos.x >= t.x - 10 && pos.x <= t.x + w && pos.y >= t.y - 10 && pos.y <= t.y + h;
            });
            if (hitText && !hitText.isLocked) {
              startEditingText(hitText);
            }
          }}
          onDblTap={(e) => {
            if (!effectiveCanWrite) return;
            const stage = stageRef.current;
            if (!stage) return;
            const pos = getStagePointerPos(stage);
            if (!pos) return;
            const hitText = texts.find((t) => {
              const w = (t.text.length * (t.fontSize || 20) * 0.6) + 30;
              const h = ((t.fontSize || 20) * 1.5) + 20;
              return pos.x >= t.x - 10 && pos.x <= t.x + w && pos.y >= t.y - 10 && pos.y <= t.y + h;
            });
            if (hitText && !hitText.isLocked) {
              startEditingText(hitText);
            }
          }}
          ref={stageRef}
        >
          {/* Layer 1: Static Bounded Page Background & Section Dividers */}
          <Layer>
            <Rect
              name="background"
              x={0}
              y={0}
              width={pageWidth}
              height={pageHeight}
              fill="#ffffff"
              stroke="#cbd5e1"
              strokeWidth={1}
              perfectDrawEnabled={false}
            />
            {Array.from({ length: pageCols - 1 }).map((_, idx) => {
              const x = (idx + 1) * baseViewport.width;
              return (
                <Line
                  key={`col-guide-${idx}`}
                  name="page-grid"
                  points={[x, 0, x, pageHeight]}
                  stroke="#cbd5e1"
                  strokeWidth={1.5}
                  dash={[8, 8]}
                  perfectDrawEnabled={false}
                  listening={false}
                />
              );
            })}
            {Array.from({ length: pageRows - 1 }).map((_, idx) => {
              const y = (idx + 1) * baseViewport.height;
              return (
                <Line
                  key={`row-guide-${idx}`}
                  name="page-grid"
                  points={[0, y, pageWidth, y]}
                  stroke="#cbd5e1"
                  strokeWidth={1.5}
                  dash={[8, 8]}
                  perfectDrawEnabled={false}
                  listening={false}
                />
              );
            })}
          </Layer>

          {/* Layer 2: Dedicated Media Layer (PDFs, Images, Videos) */}
          <Layer
            ref={mediaLayerRef}
            clipX={0}
            clipY={0}
            clipWidth={pageWidth}
            clipHeight={pageHeight}
          >
            {sortedMedia.map((media) => {
              const isSelected = selectedId === media.id;
              const canInteract = effectiveCanWrite && tool === TOOLS.SELECT && !media.isPermanent;
              const canDrag = canInteract && !media.isLocked && isSelected;

              return (
                <MemoMediaItem
                  key={media.id}
                  media={media}
                  canInteract={canInteract}
                  canDrag={canDrag}
                  pageWidth={pageWidth}
                  pageHeight={pageHeight}
                  stageTransformRef={stageTransformRef}
                  onSelect={handleSelectItem}
                  onDblClickMedia={handleDblClickMedia}
                  onDragEnd={handleDragEnd}
                  onTransformEnd={handleTransformEnd}
                />
              );
            })}
            <Transformer
              ref={mediaTransformerRef}
              rotateEnabled={false}
              keepRatio={true}
              boundBoxFunc={(oldBox, newBox) => {
                if (newBox.width < 30 || newBox.height < 30) return oldBox;
                return newBox;
              }}
            />
          </Layer>

          {/* Layer 3: Committed Ink, Shapes, Text & Live Eraser */}
          <Layer
            ref={layer3Ref}
            clipX={0}
            clipY={0}
            clipWidth={pageWidth}
            clipHeight={pageHeight}
          >
            {sortedElements.map((el) => {
              const canSelect =
                effectiveCanWrite &&
                (tool === TOOLS.SELECT || (tool === TOOLS.TEXT && el.type === 'textItem'));
              const canListen =
                effectiveCanWrite &&
                (tool === TOOLS.SELECT ||
                  tool === TOOLS.ERASER ||
                  (el.type === 'textItem' && tool === TOOLS.TEXT));
              const canDrag =
                (canSelect || (tool === TOOLS.TEXT && el.type === 'textItem')) &&
                !el.item.isLocked;

              if (el.type === 'lineItem') {
                return (
                  <MemoLineItem
                    key={el.item.id}
                    item={el.item}
                    canSelect={canSelect}
                    canListen={canListen}
                    canDrag={canDrag}
                    onSelect={handleSelectItem}
                    onDragEnd={handleDragEnd}
                    onTransformEnd={handleTransformEnd}
                  />
                );
              }
              if (el.type === 'shapeItem') {
                return (
                  <MemoShapeItem
                    key={el.item.id}
                    item={el.item}
                    canSelect={canSelect}
                    canListen={canListen}
                    canDrag={canDrag}
                    onSelect={handleSelectItem}
                    onDragEnd={handleDragEnd}
                    onTransformEnd={handleTransformEnd}
                  />
                );
              }
              if (el.type === 'textItem') {
                return (
                  <MemoTextItem
                    key={el.item.id}
                    item={el.item}
                    isHidden={textInput?.id === el.item.id}
                    canSelect={canSelect}
                    canListen={canListen}
                    canDrag={canDrag}
                    isTextTool={tool === TOOLS.TEXT}
                    effectiveCanWrite={effectiveCanWrite}
                    onSelect={handleSelectItem}
                    onEditText={startEditingText}
                    onDragEnd={handleDragEnd}
                    onTransformEnd={handleTransformEnd}
                  />
                );
              }
              return null;
            })}

            {/* Live imperative eraser stroke inside Layer 3 for real-time destination-out */}
            <Line
              ref={activeEraserNodeRef}
              x={0}
              y={0}
              points={[]}
              stroke="#ffffff"
              strokeWidth={24}
              tension={0.5}
              lineCap="round"
              lineJoin="round"
              globalCompositeOperation="destination-out"
              perfectDrawEnabled={false}
              shadowForStrokeEnabled={false}
              listening={false}
              visible={false}
            />

            {/* Draggable Endpoint Handles for Selected Straight Line */}
            {effectiveCanWrite &&
              tool === TOOLS.SELECT &&
              selectedShape &&
              (selectedShape.type === 'line' || selectedShape.type === 'quick_arrow') &&
              !selectedShape.isLocked &&
              selectedShape.points &&
              selectedShape.points.length >= 4 && (
                <>
                  {[0, 1].map((endpointIdx) => {
                    const px = (selectedShape.x || 0) + selectedShape.points![endpointIdx * 2];
                    const py = (selectedShape.y || 0) + selectedShape.points![endpointIdx * 2 + 1];
                    return (
                      <KonvaCircle
                        key={`line-handle-${selectedShape.id}-${endpointIdx}`}
                        x={px}
                        y={py}
                        radius={6}
                        fill="#ffffff"
                        stroke="#2563EB"
                        strokeWidth={2}
                        draggable
                        onMouseDown={(e) => {
                          e.cancelBubble = true;
                        }}
                        onDragStart={(e) => {
                          e.cancelBubble = true;
                        }}
                        onDragMove={(e) => {
                          e.cancelBubble = true;
                          const newAbsX = e.target.x();
                          const newAbsY = e.target.y();
                          setShapes((prev) =>
                            prev.map((s) => {
                              if (s.id !== selectedShape.id || !s.points) return s;
                              const nextPts = [...s.points];
                              nextPts[endpointIdx * 2] = newAbsX - (s.x || 0);
                              nextPts[endpointIdx * 2 + 1] = newAbsY - (s.y || 0);
                              const updated = { ...s, points: nextPts };
                              sendBoardOp({ type: 'upsert-shape', item: updated }, true);
                              return updated;
                            })
                          );
                        }}
                        onDragEnd={(e) => {
                          e.cancelBubble = true;
                          const newAbsX = e.target.x();
                          const newAbsY = e.target.y();
                          setShapes((prev) =>
                            prev.map((s) => {
                              if (s.id !== selectedShape.id || !s.points) return s;
                              const absPts = [
                                (s.x || 0) + s.points[0],
                                (s.y || 0) + s.points[1],
                                (s.x || 0) + s.points[2],
                                (s.y || 0) + s.points[3],
                              ];
                              absPts[endpointIdx * 2] = newAbsX;
                              absPts[endpointIdx * 2 + 1] = newAbsY;
                              const minX = Math.min(absPts[0], absPts[2]);
                              const minY = Math.min(absPts[1], absPts[3]);
                              const updated: ShapeData = {
                                ...s,
                                x: minX,
                                y: minY,
                                points: [
                                  absPts[0] - minX,
                                  absPts[1] - minY,
                                  absPts[2] - minX,
                                  absPts[3] - minY,
                                ],
                              };
                              sendBoardOp({ type: 'upsert-shape', item: updated });
                              return updated;
                            })
                          );
                          setShouldSaveHistory(true);
                        }}
                      />
                    );
                  })}
                </>
              )}

            <Transformer
              ref={annotationTransformerRef}
              rotateEnabled={true}
              keepRatio={false}
              boundBoxFunc={(oldBox, newBox) => {
                if (newBox.width < 12 || newBox.height < 12) return oldBox;
                return newBox;
              }}
              onDblClick={(e) => {
                e.cancelBubble = true;
                if (selectedText && !selectedText.isLocked) {
                  startEditingText(selectedText);
                }
              }}
              onDblTap={(e) => {
                e.cancelBubble = true;
                if (selectedText && !selectedText.isLocked) {
                  startEditingText(selectedText);
                }
              }}
            />
          </Layer>

          {/* Layer 4: Isolated Active Drawing Preview Layer (zero React re-renders during drag) */}
          <Layer
            ref={activeDrawLayerRef}
            clipX={0}
            clipY={0}
            clipWidth={pageWidth}
            clipHeight={pageHeight}
            listening={false}
          >
            <Line
              ref={activeStrokeNodeRef}
              lineCap="round"
              lineJoin="round"
              perfectDrawEnabled={false}
              shadowForStrokeEnabled={false}
              listening={false}
              visible={false}
            />
            <Rect
              ref={activeRectNodeRef}
              perfectDrawEnabled={false}
              shadowForStrokeEnabled={false}
              listening={false}
              visible={false}
            />
            <KonvaEllipse
              ref={activeEllipseNodeRef}
              radiusX={0}
              radiusY={0}
              perfectDrawEnabled={false}
              shadowForStrokeEnabled={false}
              listening={false}
              visible={false}
            />
            <KonvaArrow
              ref={activeArrowNodeRef}
              points={[0, 0, 0, 0]}
              perfectDrawEnabled={false}
              shadowForStrokeEnabled={false}
              listening={false}
              visible={false}
            />
          </Layer>

          {/* Layer 5: Isolated Non-listening Live Participant Cursors Layer */}
          <RemoteCursorsLayer remoteCursors={remoteCursors} />
        </Stage>

        {textInput && effectiveCanWrite && (
          <div
            style={{
              position: 'absolute',
              left: `${textInput.x * stageScale + stagePos.x}px`,
              top: `${textInput.y * stageScale + stagePos.y}px`,
              zIndex: 60,
            }}
            className="flex flex-col gap-1 items-start"
            onClick={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <textarea
              ref={textInputRef}
              value={textInput.value}
              onChange={(e) => setTextInput({ ...textInput, value: e.target.value })}
              onBlur={handleTextSubmit}
              onKeyDown={handleTextAreaKeyDown}
              style={{
                color: textInput.color || color,
                fontSize: `${(textInput.fontSize || textFontSize || 20) * stageScale}px`,
                fontWeight: textInput.fontStyle === 'bold' ? 'bold' : 'normal',
                lineHeight: 1.25,
                fontFamily: 'Plus Jakarta Sans, sans-serif',
              }}
              className="bg-white/95 backdrop-blur-sm border-2 border-blue-500 rounded px-2.5 py-1.5 shadow-2xl outline-none resize min-w-[160px] min-h-[44px]"
              placeholder="Type here..."
            />
            <div className="flex items-center gap-1.5 bg-slate-900/90 backdrop-blur text-white text-[11px] px-2.5 py-1 rounded shadow pointer-events-none">
              <span>Enter to save</span>
              <span className="opacity-40">•</span>
              <span>Shift+Enter for newline</span>
              <span className="opacity-40">•</span>
              <span>Esc to cancel</span>
            </div>
          </div>
        )}
      </div>

      {/* Context Menu */}
      {contextMenu && effectiveCanWrite && (
        <div
          className="fixed bg-white shadow-xl rounded-lg py-1 z-50 border border-gray-200 min-w-[160px]"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          {texts.find((t) => t.id === contextMenu.id && !t.isLocked) && (
            <button
              className="w-full text-left px-4 py-2 text-sm text-gray-700 hover:bg-gray-100 flex items-center gap-2"
              onClick={() => {
                const targetText = texts.find((t) => t.id === contextMenu.id);
                if (targetText) startEditingText(targetText);
                setContextMenu(null);
              }}
            >
              <Edit3 size={15} /> Edit Text
            </button>
          )}
          <button
            className="w-full text-left px-4 py-2 text-sm text-gray-700 hover:bg-gray-100 flex items-center gap-2"
            onClick={() => {
              toggleLockItem(contextMenu.id);
              setContextMenu(null);
            }}
          >
            {images.find((i) => i.id === contextMenu.id)?.isLocked ||
            shapes.find((s) => s.id === contextMenu.id)?.isLocked ||
            texts.find((t) => t.id === contextMenu.id)?.isLocked ||
            lines.find((l) => l.id === contextMenu.id)?.isLocked ? (
              <>
                <Unlock size={15} /> Unlock Element
              </>
            ) : (
              <>
                <Lock size={15} /> Lock Element
              </>
            )}
          </button>
          <button
            className="w-full text-left px-4 py-2 text-sm text-gray-700 hover:bg-gray-100"
            onClick={() => {
              bringToFront(contextMenu.id);
              setContextMenu(null);
            }}
          >
            Bring to Front
          </button>
          <button
            className="w-full text-left px-4 py-2 text-sm text-gray-700 hover:bg-gray-100"
            onClick={() => {
              sendToBack(contextMenu.id);
              setContextMenu(null);
            }}
          >
            Send to Back
          </button>
          <div className="h-px bg-gray-200 my-1" />
          <button
            className="w-full text-left px-4 py-2 text-sm text-red-600 hover:bg-red-50 flex items-center gap-2"
            onClick={() => {
              deleteSelected();
              setContextMenu(null);
            }}
          >
            <Trash2 size={15} /> Delete
          </button>
        </div>
      )}

      {/* Info Button and Panel */}
      <div className="absolute bottom-4 right-4 z-20 flex flex-col items-end">
        {showInfo && (
          <div className="bg-white/95 backdrop-blur shadow-xl rounded-xl p-4 mb-3 w-72 border border-gray-200 text-xs text-gray-600 space-y-2">
            <h3 className="font-bold text-gray-800 text-sm border-b pb-1 mb-2">
              Shortcuts & Controls
            </h3>
            <p>
              <strong>Live Collaboration:</strong> Click the <strong>Users</strong> icon in the toolbar to host a room or join with a 6-digit code. New guests join in View-Only mode until the host enables write access.
            </p>
            <p>
              <strong>Page Lock:</strong> Toggle the lock icon in the toolbar to freeze the page position while writing.
            </p>
            <p>
              <strong>Expand Page:</strong> Click the down/right arrow icons in the toolbar to add +100% VH or +100% VW.
            </p>
            <p>
              <strong>Media (PDF/Image/Video):</strong> Click once with Select (V) to show resize/lock controls, then drag. Double-click a video to play/pause.
            </p>
            <p>
              <strong>Quick Arrow (Q):</strong> Click or drag to point at anything. Drawing a new arrow replaces your previous one, or erase it anytime.
            </p>
            <p>
              <strong>Polygons:</strong> Select Rectangle tool, press <strong>3–9</strong> to set sides. Hold <strong>Ctrl</strong> for regular shapes.
            </p>
          </div>
        )}
        <button
          onClick={() => setShowInfo(!showInfo)}
          className={`p-2.5 rounded-full shadow-lg border transition-colors ${
            showInfo
              ? 'bg-blue-600 text-white border-blue-600'
              : 'bg-white/90 backdrop-blur text-gray-600 border-gray-200 hover:bg-gray-50'
          }`}
          title="Shortcuts & Instructions"
        >
          <Info size={20} />
        </button>
      </div>
    </div>
  );
}
