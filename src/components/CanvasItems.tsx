import React, { useMemo } from 'react';
import {
  Layer,
  Line,
  Text as KonvaText,
  Rect,
  Ellipse as KonvaEllipse,
  Image as KonvaImage,
  Arrow,
  Group,
} from 'react-konva';
import { ToolType } from '../constants';

export interface LineData {
  id: string;
  tool: ToolType;
  x?: number;
  y?: number;
  points: number[];
  color: string;
  strokeWidth: number;
  timestamp: number;
  isLocked?: boolean;
}

export interface TextData {
  id: string;
  x: number;
  y: number;
  text: string;
  color: string;
  fontSize: number;
  timestamp: number;
  isLocked?: boolean;
  rotation?: number;
  fontStyle?: 'normal' | 'bold' | 'italic';
}

export interface ShapeData {
  id: string;
  type: 'line' | 'circle' | 'rectangle' | 'ellipse' | 'area_eraser' | 'quick_arrow';
  x: number;
  y: number;
  width?: number;
  height?: number;
  points?: number[];
  sides?: number;
  isRegular?: boolean;
  color: string;
  strokeWidth: number;
  timestamp: number;
  isLocked?: boolean;
  ownerId?: string;
}

export interface MediaData {
  id: string;
  mediaType: 'image' | 'pdf' | 'video';
  element: HTMLImageElement | HTMLVideoElement;
  src?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  timestamp: number;
  isPermanent?: boolean;
  isLocked?: boolean;
  isPlaying?: boolean;
  isMuted?: boolean;
}

export interface SerializedMediaData {
  id: string;
  mediaType: 'image' | 'pdf' | 'video';
  src: string;
  x: number;
  y: number;
  width: number;
  height: number;
  timestamp: number;
  isPermanent?: boolean;
  isLocked?: boolean;
}

export interface RemoteCursorData {
  name: string;
  color: string;
  x: number;
  y: number;
}

interface LineItemProps {
  item: LineData;
  canSelect: boolean;
  canListen: boolean;
  canDrag: boolean;
  onSelect: (id: string) => void;
  onDragEnd: (e: any, id: string, type: 'line') => void;
  onTransformEnd: (e: any, id: string, type: 'line') => void;
}

export const MemoLineItem = React.memo(function MemoLineItem({
  item,
  canSelect,
  canListen,
  canDrag,
  onSelect,
  onDragEnd,
  onTransformEnd,
}: LineItemProps) {
  const isEraser = item.tool === 'eraser';
  const listen = isEraser ? false : canListen;

  return (
    <Line
      id={item.id}
      x={item.x || 0}
      y={item.y || 0}
      points={item.points}
      stroke={item.color}
      strokeWidth={item.strokeWidth}
      hitStrokeWidth={listen ? Math.max(20, item.strokeWidth) : 0}
      tension={0.5}
      lineCap="round"
      lineJoin="round"
      opacity={item.tool === 'marker' ? 0.5 : 1}
      globalCompositeOperation={isEraser ? 'destination-out' : 'source-over'}
      perfectDrawEnabled={false}
      shadowForStrokeEnabled={false}
      listening={listen}
      draggable={canDrag}
      dragDistance={3}
      onMouseDown={(e) => {
        if (canSelect) {
          e.cancelBubble = true;
          onSelect(item.id);
        }
      }}
      onClick={(e) => {
        if (canSelect) {
          e.cancelBubble = true;
          onSelect(item.id);
        }
      }}
      onTap={(e) => {
        if (canSelect) {
          e.cancelBubble = true;
          onSelect(item.id);
        }
      }}
      onDragStart={(e) => {
        e.cancelBubble = true;
        if (canSelect) onSelect(item.id);
      }}
      onDragEnd={(e) => onDragEnd(e, item.id, 'line')}
      onTransformEnd={(e) => onTransformEnd(e, item.id, 'line')}
    />
  );
});

interface ShapeItemProps {
  item: ShapeData;
  canSelect: boolean;
  canListen: boolean;
  canDrag: boolean;
  onSelect: (id: string) => void;
  onDragEnd: (e: any, id: string, type: 'shape') => void;
  onTransformEnd: (e: any, id: string, type: 'shape') => void;
}

export function getPolygonPoints(sidesCount: number, w: number, h: number): number[] {
  const pts: number[] = [];
  const rx = Math.abs(w) / 2;
  const ry = Math.abs(h) / 2;
  const cx = w / 2;
  const cy = h / 2;
  for (let i = 0; i < sidesCount; i++) {
    const angle = (i * 2 * Math.PI) / sidesCount - Math.PI / 2;
    pts.push(cx + rx * Math.cos(angle));
    pts.push(cy + ry * Math.sin(angle));
  }
  return pts;
}

export const MemoShapeItem = React.memo(function MemoShapeItem({
  item,
  canSelect,
  canListen,
  canDrag,
  onSelect,
  onDragEnd,
  onTransformEnd,
}: ShapeItemProps) {
  const sides = item.sides || 4;
  const polygonPoints = useMemo(() => {
    if (item.type === 'rectangle' && sides !== 4) {
      return getPolygonPoints(sides, item.width || 0, item.height || 0);
    }
    return null;
  }, [item.type, sides, item.width, item.height]);

  const commonHandlers = {
    onMouseDown: (e: any) => {
      if (canSelect) {
        e.cancelBubble = true;
        onSelect(item.id);
      }
    },
    onClick: (e: any) => {
      if (canSelect) {
        e.cancelBubble = true;
        onSelect(item.id);
      }
    },
    onTap: (e: any) => {
      if (canSelect) {
        e.cancelBubble = true;
        onSelect(item.id);
      }
    },
    onDragStart: (e: any) => {
      e.cancelBubble = true;
      if (canSelect) onSelect(item.id);
    },
    onDragEnd: (e: any) => onDragEnd(e, item.id, 'shape'),
    onTransformEnd: (e: any) => onTransformEnd(e, item.id, 'shape'),
  };

  if (item.type === 'line') {
    return (
      <Line
        id={item.id}
        x={item.x || 0}
        y={item.y || 0}
        points={item.points || []}
        stroke={item.color}
        strokeWidth={item.strokeWidth}
        hitStrokeWidth={canListen ? Math.max(20, item.strokeWidth) : 0}
        lineCap="round"
        lineJoin="round"
        perfectDrawEnabled={false}
        shadowForStrokeEnabled={false}
        listening={canListen}
        draggable={canDrag}
        dragDistance={3}
        {...commonHandlers}
      />
    );
  }

  if (item.type === 'quick_arrow') {
    const pointerSize = Math.max(10, item.strokeWidth * 3.5);
    return (
      <Arrow
        id={item.id}
        x={item.x || 0}
        y={item.y || 0}
        points={item.points || []}
        stroke={item.color}
        fill={item.color}
        strokeWidth={item.strokeWidth}
        pointerLength={pointerSize}
        pointerWidth={pointerSize}
        hitStrokeWidth={canListen ? Math.max(24, item.strokeWidth + 16) : 0}
        lineCap="round"
        lineJoin="round"
        perfectDrawEnabled={false}
        shadowForStrokeEnabled={false}
        listening={canListen}
        draggable={canDrag}
        dragDistance={3}
        {...commonHandlers}
      />
    );
  }

  if (item.type === 'circle' || item.type === 'ellipse') {
    return (
      <KonvaEllipse
        id={item.id}
        x={item.x}
        y={item.y}
        radiusX={(item.width || 0) / 2}
        radiusY={(item.height || 0) / 2}
        fill={canListen ? 'rgba(0,0,0,0.001)' : undefined}
        stroke={item.color}
        strokeWidth={item.strokeWidth}
        hitStrokeWidth={canListen ? 20 : 0}
        perfectDrawEnabled={false}
        shadowForStrokeEnabled={false}
        listening={canListen}
        draggable={canDrag}
        dragDistance={3}
        {...commonHandlers}
      />
    );
  }

  if (item.type === 'rectangle') {
    if (polygonPoints) {
      return (
        <Line
          id={item.id}
          x={item.x}
          y={item.y}
          points={polygonPoints}
          closed={true}
          fill={canListen ? 'rgba(0,0,0,0.001)' : undefined}
          stroke={item.color}
          strokeWidth={item.strokeWidth}
          hitStrokeWidth={canListen ? 20 : 0}
          perfectDrawEnabled={false}
          shadowForStrokeEnabled={false}
          listening={canListen}
          draggable={canDrag}
          dragDistance={3}
          {...commonHandlers}
        />
      );
    }

    return (
      <Rect
        id={item.id}
        x={item.x}
        y={item.y}
        width={item.width || 0}
        height={item.height || 0}
        fill={canListen ? 'rgba(0,0,0,0.001)' : undefined}
        stroke={item.color}
        strokeWidth={item.strokeWidth}
        hitStrokeWidth={canListen ? 20 : 0}
        perfectDrawEnabled={false}
        shadowForStrokeEnabled={false}
        listening={canListen}
        draggable={canDrag}
        dragDistance={3}
        {...commonHandlers}
      />
    );
  }

  if (item.type === 'area_eraser') {
    return (
      <Line
        id={item.id}
        points={item.points || []}
        fill="#ffffff"
        closed
        listening={false}
        perfectDrawEnabled={false}
        shadowForStrokeEnabled={false}
        globalCompositeOperation="destination-out"
      />
    );
  }

  return null;
});

interface TextItemProps {
  item: TextData;
  isHidden: boolean;
  canSelect: boolean;
  canListen: boolean;
  canDrag: boolean;
  isTextTool: boolean;
  effectiveCanWrite: boolean;
  onSelect: (id: string) => void;
  onEditText: (item: TextData) => void;
  onDragEnd: (e: any, id: string, type: 'text') => void;
  onTransformEnd: (e: any, id: string, type: 'text') => void;
}

export const MemoTextItem = React.memo(function MemoTextItem({
  item,
  isHidden,
  canSelect,
  canListen,
  canDrag,
  isTextTool,
  effectiveCanWrite,
  onSelect,
  onEditText,
  onDragEnd,
  onTransformEnd,
}: TextItemProps) {
  return (
    <KonvaText
      id={item.id}
      x={item.x}
      y={item.y}
      text={item.text}
      fontSize={item.fontSize}
      fontStyle={item.fontStyle || 'normal'}
      rotation={item.rotation || 0}
      fill={item.color}
      fontFamily="Plus Jakarta Sans, sans-serif"
      visible={!isHidden}
      perfectDrawEnabled={false}
      shadowForStrokeEnabled={false}
      listening={canListen}
      draggable={canDrag}
      dragDistance={3}
      hitFunc={(context, shape) => {
        context.beginPath();
        context.rect(-8, -8, shape.width() + 16, shape.height() + 16);
        context.fillStrokeShape(shape);
      }}
      onMouseDown={(e) => {
        e.cancelBubble = true;
        if (canSelect) {
          onSelect(item.id);
        }
      }}
      onClick={(e) => {
        e.cancelBubble = true;
        if (isTextTool) {
          if (effectiveCanWrite && !item.isLocked) {
            onEditText(item);
          }
        } else if (canSelect) {
          onSelect(item.id);
        }
      }}
      onTap={(e) => {
        e.cancelBubble = true;
        if (isTextTool) {
          if (effectiveCanWrite && !item.isLocked) {
            onEditText(item);
          }
        } else if (canSelect) {
          onSelect(item.id);
        }
      }}
      onDblClick={(e) => {
        if (effectiveCanWrite && !item.isLocked) {
          e.cancelBubble = true;
          onEditText(item);
        }
      }}
      onDblTap={(e) => {
        if (effectiveCanWrite && !item.isLocked) {
          e.cancelBubble = true;
          onEditText(item);
        }
      }}
      onDragStart={(e) => {
        e.cancelBubble = true;
        if (canSelect) onSelect(item.id);
      }}
      onDragEnd={(e) => onDragEnd(e, item.id, 'text')}
      onTransformEnd={(e) => onTransformEnd(e, item.id, 'text')}
    />
  );
});

interface MediaItemProps {
  media: MediaData;
  canInteract: boolean;
  canDrag: boolean;
  pageWidth: number;
  pageHeight: number;
  stageTransformRef: React.MutableRefObject<{ x: number; y: number; scale: number }>;
  onSelect: (id: string) => void;
  onDblClickMedia: (media: MediaData) => void;
  onDragEnd: (e: any, id: string, type: 'image') => void;
  onTransformEnd: (e: any, id: string, type: 'image') => void;
}

export const MemoMediaItem = React.memo(function MemoMediaItem({
  media,
  canInteract,
  canDrag,
  pageWidth,
  pageHeight,
  stageTransformRef,
  onSelect,
  onDblClickMedia,
  onDragEnd,
  onTransformEnd,
}: MediaItemProps) {
  return (
    <KonvaImage
      id={media.id}
      image={media.element}
      x={media.x}
      y={media.y}
      width={media.width}
      height={media.height}
      perfectDrawEnabled={false}
      listening={canInteract}
      draggable={canDrag}
      dragDistance={6}
      dragBoundFunc={(pos) => {
        const tf = stageTransformRef.current;
        const localX = Math.max(0, Math.min(pageWidth - media.width, (pos.x - tf.x) / tf.scale));
        const localY = Math.max(0, Math.min(pageHeight - media.height, (pos.y - tf.y) / tf.scale));
        return {
          x: localX * tf.scale + tf.x,
          y: localY * tf.scale + tf.y,
        };
      }}
      onClick={(e) => {
        if (canInteract) {
          e.cancelBubble = true;
          onSelect(media.id);
        }
      }}
      onTap={(e) => {
        if (canInteract) {
          e.cancelBubble = true;
          onSelect(media.id);
        }
      }}
      onDblClick={(e) => {
        if (!canInteract) return;
        e.cancelBubble = true;
        onDblClickMedia(media);
      }}
      onDragStart={(e) => {
        e.cancelBubble = true;
      }}
      onDragEnd={(e) => onDragEnd(e, media.id, 'image')}
      onTransformEnd={(e) => onTransformEnd(e, media.id, 'image')}
    />
  );
});

export const RemoteCursorsLayer = React.memo(function RemoteCursorsLayer({
  remoteCursors,
}: {
  remoteCursors: Record<string, RemoteCursorData>;
}) {
  const entries = Object.entries(remoteCursors);
  return (
    <Layer listening={false}>
      {entries.map(([uid, cur]) => (
        <Group key={`cursor-${uid}`} x={cur.x} y={cur.y} listening={false}>
          <Arrow
            points={[14, 14, 0, 0]}
            pointerLength={8}
            pointerWidth={8}
            fill={cur.color}
            stroke={cur.color}
            strokeWidth={2}
            perfectDrawEnabled={false}
            shadowForStrokeEnabled={false}
            listening={false}
          />
          <Rect
            x={12}
            y={14}
            width={Math.max(44, cur.name.length * 7 + 12)}
            height={20}
            fill={cur.color}
            cornerRadius={4}
            perfectDrawEnabled={false}
            listening={false}
          />
          <KonvaText
            x={18}
            y={18}
            text={cur.name}
            fontSize={11}
            fontStyle="bold"
            fill="#ffffff"
            fontFamily="Plus Jakarta Sans, sans-serif"
            perfectDrawEnabled={false}
            listening={false}
          />
        </Group>
      ))}
    </Layer>
  );
});
