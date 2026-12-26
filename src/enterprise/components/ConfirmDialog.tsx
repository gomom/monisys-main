import * as AlertDialog from "@radix-ui/react-alert-dialog";
import { Button } from "./controls";

/** Says what will happen before a change to several items. Rendered in place, inside the scoped styles. */
export function ConfirmDialog({ title, description, actionLabel, onCancel, onConfirm }: {
  title: string; description: string; actionLabel: string; onCancel: () => void; onConfirm: () => void;
}) {
  return (
    <AlertDialog.Root open onOpenChange={(open) => { if (!open) onCancel(); }}>
      <AlertDialog.Overlay className="ms-scrim">
        <AlertDialog.Content className="ms-dialog">
          <AlertDialog.Title asChild><h2>{title}</h2></AlertDialog.Title>
          <AlertDialog.Description>{description}</AlertDialog.Description>
          <footer>
            <AlertDialog.Cancel asChild><Button variant="outline">Cancel</Button></AlertDialog.Cancel>
            <Button onClick={onConfirm}>{actionLabel}</Button>
          </footer>
        </AlertDialog.Content>
      </AlertDialog.Overlay>
    </AlertDialog.Root>
  );
}
