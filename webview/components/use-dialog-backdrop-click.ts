import { useRef, type MouseEvent, type PointerEvent } from "react";

export function useDialogBackdropClick(onClose: () => void) {
  const pressedBackdrop = useRef(false);

  return {
    onPointerDown: (event: PointerEvent<HTMLDialogElement>) => {
      event.stopPropagation();
      if (event.isPrimary) pressedBackdrop.current = event.target === event.currentTarget;
    },
    onClick: (event: MouseEvent<HTMLDialogElement>) => {
      event.stopPropagation();
      const startedOnBackdrop = pressedBackdrop.current;
      pressedBackdrop.current = false;
      if (!startedOnBackdrop || event.target !== event.currentTarget) return;

      const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
      if (event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom) onClose();
    },
  };
}
