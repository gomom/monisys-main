/**
 * Copies text; throws when the browser refuses. navigator.clipboard does not exist on http:// pages,
 * so there it selects a hidden field and uses the browser's older copy command.
 */
export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);

  const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  // An open dialog pulls focus back from anything outside it, so the field goes inside.
  const host = focused?.closest('[role="dialog"], [role="alertdialog"]') ?? document.body;
  const field = document.createElement("textarea");
  field.value = text;
  field.readOnly = true;
  field.setAttribute("aria-hidden", "true");
  field.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
  host.appendChild(field);
  let copied = false;
  try {
    field.focus({ preventScroll: true });
    field.select();
    copied = document.execCommand("copy");
  } finally {
    field.remove();
    focused?.focus({ preventScroll: true });
  }
  if (!copied) throw new Error("the browser refused to copy");
}
