import type { ComponentChildren } from "preact";
import { useEffect, useRef } from "preact/hooks";

/**
 * A modal dialog on the platform's <dialog>: focus moves into it, Escape and the backdrop close it,
 * and the rest of the page is inert while it's open.
 */
export function Dialog({
  title,
  onClose,
  children,
  class: className = "",
  labelledBy,
}: {
  title?: string;
  onClose: () => void;
  children: ComponentChildren;
  class?: string;
  labelledBy?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleID = labelledBy ?? "dialog-title";
  useEffect(() => {
    const dialog = ref.current!;
    if (!dialog.open) dialog.showModal();
    const onCancel = (event: Event) => {
      event.preventDefault();
      onClose();
    };
    dialog.addEventListener("cancel", onCancel);
    return () => dialog.removeEventListener("cancel", onCancel);
  }, [onClose]);
  return (
    <dialog
      ref={ref}
      class={`dialog ${className}`}
      aria-labelledby={title || labelledBy ? titleID : undefined}
      onClick={(event) => {
        // A click on the backdrop (outside the content) closes it.
        if (event.target === ref.current) onClose();
      }}
    >
      <div class="dialog-content">
        {title && (
          <h2 id={titleID} class="dialog-title">
            {title}
          </h2>
        )}
        {children}
      </div>
    </dialog>
  );
}
