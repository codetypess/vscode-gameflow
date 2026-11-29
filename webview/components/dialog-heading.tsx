import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "./ui/button";

interface DialogHeadingProps extends ComponentPropsWithoutRef<"header"> {
  heading: string;
  icon?: ReactNode;
  headingId?: string;
  closeLabel?: string;
  onClose: () => void;
  closeDisabled?: boolean;
}

export function DialogHeading({ heading, icon, headingId, closeLabel, onClose, closeDisabled, children, ...props }: DialogHeadingProps) {
  return <header {...props} className="floating-heading dialog-heading">
    {icon}
    <strong id={headingId} title={heading}>{heading}</strong>
    {children}
    <Button type="button" size="icon" variant="ghost" className="dialog-close" aria-label={closeLabel ?? `关闭${heading}`} disabled={closeDisabled} onClick={onClose}><X size={14} /></Button>
  </header>;
}
