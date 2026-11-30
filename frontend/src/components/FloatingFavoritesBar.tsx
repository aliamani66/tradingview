import React, { useRef, useState } from 'react';
import { GripVertical, TrendingUp } from 'lucide-react';
import { useChartStore } from '../store/useChartStore';
import { ALL_DRAWING_TOOLS_MAP } from './LeftDrawingBar';

export const FloatingFavoritesBar: React.FC = () => {
  const {
    favoriteTools,
    floatingFavVisible,
    floatingFavPos,
    setFloatingFavPos,
    reorderFavoriteTools,
    activeTool,
    setActiveTool,
  } = useChartStore();

  const barDragRef = useRef<{ mx: number; my: number; x: number; y: number } | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [draggingToolId, setDraggingToolId] = useState<string | null>(null);

  if (!floatingFavVisible || favoriteTools.length === 0) return null;

  // Drag entire toolbar via left Grip handle
  const handleBarMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    barDragRef.current = {
      mx: e.clientX,
      my: e.clientY,
      x: floatingFavPos.x,
      y: floatingFavPos.y,
    };

    const onMove = (ev: MouseEvent) => {
      if (!barDragRef.current) return;
      const nx = Math.max(
        48,
        Math.min(window.innerWidth - 200, barDragRef.current.x + (ev.clientX - barDragRef.current.mx))
      );
      const ny = Math.max(
        42,
        Math.min(window.innerHeight - 60, barDragRef.current.y + (ev.clientY - barDragRef.current.my))
      );
      setFloatingFavPos({ x: nx, y: ny });
    };

    const onUp = () => {
      barDragRef.current = null;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Seamless Live-Swap Pointer Drag-to-Reorder for individual tool icons
  const handleItemMouseDown = (e: React.MouseEvent, toolId: string) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    let moved = false;

    const onMove = (ev: MouseEvent) => {
      if (!moved && Math.abs(ev.clientX - startX) >= 5) {
        moved = true;
        setDraggingToolId(toolId);
      }
      if (!moved) return;

      const curList = useChartStore.getState().favoriteTools;
      const curIdx = curList.indexOf(toolId);
      if (curIdx === -1) return;

      for (let i = 0; i < curList.length; i++) {
        if (i === curIdx) continue;
        const btn = itemRefs.current[i];
        if (!btn) continue;
        const rect = btn.getBoundingClientRect();
        const centerX = rect.left + rect.width / 2;
        if ((i > curIdx && ev.clientX > centerX) || (i < curIdx && ev.clientX < centerX)) {
          reorderFavoriteTools(curIdx, i);
          break;
        }
      }
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      setDraggingToolId(null);
      if (!moved) {
        const curActive = useChartStore.getState().activeTool;
        setActiveTool(curActive === toolId ? null : toolId);
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <div
      style={{ left: `${floatingFavPos.x}px`, top: `${floatingFavPos.y}px` }}
      className="fixed z-30 flex items-center gap-1 px-2 py-1.5 rounded-lg bg-[#1e222d]/95 border border-[#363c4e] shadow-xl backdrop-blur-md select-none"
    >
      <div
        onMouseDown={handleBarMouseDown}
        title="Drag Favorites Toolbar"
        className="px-1 py-1.5 cursor-grab active:cursor-grabbing text-[#868993] hover:text-[#d1d4dc]"
      >
        <GripVertical className="w-4 h-4" />
      </div>

      {favoriteTools.map((toolId, idx) => {
        const meta = ALL_DRAWING_TOOLS_MAP[toolId] || {
          label: toolId,
          icon: <TrendingUp className="w-[19px] h-[19px]" />,
        };
        const isActive = activeTool === toolId;
        const isDragging = draggingToolId === toolId;
        return (
          <button
            key={toolId}
            ref={(el) => {
              itemRefs.current[idx] = el;
            }}
            onMouseDown={(e) => handleItemMouseDown(e, toolId)}
            title={`${meta.label} (Click to use · Drag left/right to reorder)`}
            className={`w-9 h-9 rounded-md flex items-center justify-center [&_svg]:w-[19px] [&_svg]:h-[19px] transition-transform duration-150 ease-out cursor-pointer ${
              isDragging
                ? 'scale-110 bg-[#5b9cf6]/30 ring-1 ring-[#5b9cf6] z-10 shadow-lg cursor-grabbing text-white'
                : isActive
                ? 'bg-[#5b9cf6]/25 text-[#5b9cf6]'
                : 'text-[#d1d4dc] hover:bg-[#2a2e39]'
            }`}
          >
            {meta.icon}
          </button>
        );
      })}
    </div>
  );
};
