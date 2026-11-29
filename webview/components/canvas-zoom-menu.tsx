import * as Menu from "@radix-ui/react-dropdown-menu";
import { Check } from "lucide-react";
import { Button } from "./ui/button";
import "./canvas-zoom-menu.css";

const ZOOM_PRESETS = [0.1, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3];

export function CanvasZoomMenu({ zoom, onZoomChange, label = "缩放比例" }: { zoom: number; onZoomChange: (zoom: number) => void; label?: string }) {
  const percentage = Math.round(zoom * 100);
  const current = ZOOM_PRESETS.find(preset => Math.abs(preset - zoom) < 0.000001);
  return <Menu.Root modal={false}>
    <Menu.Trigger asChild><Button type="button" size="icon" variant="ghost" className="canvas-zoom-percentage" aria-label={`${label}：${percentage}%`} title="选择缩放比例">{percentage}%</Button></Menu.Trigger>
    <Menu.Portal><Menu.Content loop side="bottom" align="start" sideOffset={5} collisionPadding={8} className="layer-context-menu canvas-zoom-menu" aria-label={label}
      onPointerDown={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
      <Menu.RadioGroup value={current === undefined ? "" : String(current)} onValueChange={value => onZoomChange(Number(value))}>
        {ZOOM_PRESETS.map(preset => <Menu.RadioItem key={preset} value={String(preset)}>
          <span>{Math.round(preset * 100)}%</span><Menu.ItemIndicator><Check size={14} aria-hidden="true" /></Menu.ItemIndicator>
        </Menu.RadioItem>)}
      </Menu.RadioGroup>
    </Menu.Content></Menu.Portal>
  </Menu.Root>;
}
