/** A button that asks first. Two steps without script: open, then confirm. Pressing it again closes it. */
export function Confirm({
  label,
  confirm,
  action,
  fields,
  danger,
}: {
  label: string;
  /** What the second button says to a screen reader. Starts with "Confirm", the word on it. */
  confirm: string;
  action: (f: FormData) => Promise<void>;
  fields: Record<string, string>;
  danger?: boolean;
}) {
  return (
    <details className="sure">
      <summary className={danger ? 'btn danger' : 'btn'}>{label}</summary>
      <form action={action}>
        {Object.entries(fields).map(([k, v]) => (
          <input key={k} type="hidden" name={k} value={v} />
        ))}
        <button className="btn danger" type="submit" aria-label={confirm}>
          Confirm
        </button>
      </form>
    </details>
  );
}
