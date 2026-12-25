import { Dialog as KDialog } from "@kobalte/core/dialog";
import type { JSX } from "@solidjs/web";
import { X } from "lucide";
import { Icon } from "../icon.tsx";

/**
 * A modal panel: a sheet from the bottom on phones, centred above. The
 * trigger opens it and gets the focus back when it closes; the first field
 * gets it when it opens.
 */
export function Dialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: JSX.Element;
  triggerClass: string;
  title: string;
  description?: string;
  children: JSX.Element;
}) {
  let body: HTMLDivElement | undefined;
  // The first field gets the focus, not the close button before it.
  const focusFirstField = (event: Event) => {
    const first = body?.querySelector<HTMLElement>(
      "input, select, textarea, button, [tabindex]:not([tabindex='-1'])",
    );
    if (!first) return;
    event.preventDefault();
    first.focus();
  };
  return (
    <KDialog open={props.open} onOpenChange={props.onOpenChange}>
      <KDialog.Trigger class={props.triggerClass}>
        {props.trigger}
      </KDialog.Trigger>
      <KDialog.Portal>
        <KDialog.Overlay class="fixed inset-0 z-40 bg-black/50 backdrop-blur-[2px]" />
        <div class="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-6">
          <KDialog.Content
            onOpenAutoFocus={focusFirstField}
            class="max-h-[calc(100dvh-1rem)] w-full max-w-lg overflow-y-auto overscroll-contain rounded-t-2xl bg-surface p-5 shadow-2xl ring-1 ring-line-strong outline-hidden sm:rounded-2xl sm:p-6"
          >
            <div class="flex items-start gap-3">
              <div class="min-w-0 flex-1">
                <KDialog.Title class="text-base font-semibold text-ink">
                  {props.title}
                </KDialog.Title>
                {props.description && (
                  <KDialog.Description class="mt-1 text-sm text-ink-2">
                    {props.description}
                  </KDialog.Description>
                )}
              </div>
              <KDialog.CloseButton class="-mt-1 -mr-1 rounded-lg p-1.5 text-ink-3 hover:bg-raised hover:text-ink">
                <Icon icon={X} />
              </KDialog.CloseButton>
            </div>
            <div ref={(el) => (body = el)} class="mt-5">
              {props.children}
            </div>
          </KDialog.Content>
        </div>
      </KDialog.Portal>
    </KDialog>
  );
}
